import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import OpenAI from "openai";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

dotenv.config();

// ============================================
// GEDÄCHTNIS (einfache JSON-Datei)
// ============================================

const DATA_DIR = path.resolve("data");
const MEMORY_FILE = path.join(DATA_DIR, "memory.json");

function loadMemory() {
  try {
    const raw = fs.readFileSync(MEMORY_FILE, "utf8");
    const data = JSON.parse(raw);

    return {
      notes: Array.isArray(data.notes) ? data.notes : [],
      rules: Array.isArray(data.rules) ? data.rules : [],
      suggestions: Array.isArray(data.suggestions) ? data.suggestions : []
    };
  } catch {
    return { notes: [], rules: [], suggestions: [] };
  }
}

function saveMemory(memory) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(MEMORY_FILE, JSON.stringify(memory, null, 2));
}

function newId() {
  return crypto.randomUUID();
}

function memoryPrompt() {
  const { notes, rules } = loadMemory();

  let text = "";

  if (rules.length > 0) {
    text += "GELERNTE REGELN (vom Benutzer freigegeben, unbedingt beachten):\n";
    text += rules.map((r) => `- ${r.text}`).join("\n");
    text += "\n\n";
  }

  if (notes.length > 0) {
    text += "NOTIZEN ÜBER DEN BENUTZER UND SEINE PROJEKTE:\n";
    text += notes.slice(-40).map((n) => `- ${n.text}`).join("\n");
    text += "\n\n";
  }

  return text || "Es gibt noch kein gespeichertes Gedächtnis.\n\n";
}

const app = express();

const PORT = Number(process.env.PORT || 3000);

const ALLOWED_ORIGIN =
  process.env.ALLOWED_ORIGIN || "http://localhost:5500";

const TEXT_MODEL =
  process.env.TEXT_MODEL || "gpt-5.6-luna";

const IMAGE_MODEL =
  process.env.IMAGE_MODEL || "gpt-image-2";

if (!process.env.OPENAI_API_KEY) {
  console.warn(
    "⚠️ OPENAI_API_KEY wurde nicht gefunden. Bitte .env prüfen."
  );
}

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY
});

app.use(
  cors({
    origin: ALLOWED_ORIGIN === "*" ? true : ALLOWED_ORIGIN
  })
);

app.use(
  express.json({
    limit: "2mb"
  })
);

app.get("/", (req, res) => {
  res.json({
    name: "AI Builder V4 Backend",
    version: "4.0.0",
    status: "online",
    endpoints: {
      health: "GET /api/health",
      chat: "POST /api/chat (persona: builder | jarvis)",
      image: "POST /api/image",
      design: "POST /api/design",
      memory: "GET/POST /api/memory, DELETE /api/memory/:kind/:id",
      improve: "POST /api/improve",
      suggestions: "POST /api/suggestions/:id/approve | reject"
    }
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    service: "AI Builder V4",
    model: TEXT_MODEL,
    imageModel: IMAGE_MODEL,
    time: new Date().toISOString()
  });
});

function cleanFiles(files) {
  if (!files || typeof files !== "object") {
    return {};
  }

  const result = {};

  for (const [filename, content] of Object.entries(files)) {
    if (typeof content !== "string") {
      continue;
    }

    result[String(filename).slice(0, 150)] =
      content.slice(0, 30000);
  }

  return result;
}

function buildProjectContext(files) {
  const safeFiles = cleanFiles(files);

  const names = Object.keys(safeFiles);

  if (names.length === 0) {
    return "Das Projekt enthält momentan keine Dateien.";
  }

  let output = "AKTUELLE PROJEKTDATEIEN:\n\n";

  for (const filename of names) {
    output += `--- ${filename} ---\n`;
    output += safeFiles[filename];
    output += "\n\n";
  }

  return output;
}

function getModeInstructions(mode) {
  switch (mode) {
    case "code":
      return `
Der Benutzer möchte programmieren.

Erzeuge möglichst direkt nutzbaren Code.
Wenn mehrere Dateien benötigt werden, erkläre klar,
welche Dateien erstellt oder verändert werden müssen.

Achte auf:
- vollständigen Code
- keine erfundenen Dateien
- funktionierende Imports
- verständliche Struktur
- keine unnötigen Abhängigkeiten
`;

    case "image":
      return `
Der Benutzer möchte ein Bild oder einen Bild-Prompt.

Erstelle eine klare Bildbeschreibung.
Wenn tatsächlich ein Bild über den Bild-Endpunkt erzeugt
werden soll, gib zusätzlich einen passenden imagePrompt zurück.
`;

    case "3d":
      return `
Der Benutzer möchte etwas mit 3D erstellen.

Bevorzuge browserbasierte Lösungen.
Wenn sinnvoll, darf Three.js verwendet werden.
Erkläre kurz, welche Dateien benötigt werden.
`;

    case "plan":
      return `
Der Benutzer möchte einen Plan für ein Projekt.

Strukturiere den Plan übersichtlich:
1. Ziel
2. Dateien
3. Funktionen
4. Umsetzung
5. nächste Schritte
`;

    default:
      return `
Behandle die Anfrage als normale AI-Builder-Anfrage.
Wenn Programmierung gewünscht ist, darfst du vollständigen Code liefern.
`;
  }
}

function getPersonaIntro(persona) {
  if (persona === "jarvis") {
    return `
Du bist JARVIS, der persönliche KI-Assistent des Benutzers.

Dein Stil: ruhig, höflich, klug und ein wenig trocken-humorvoll.
Du sprichst den Benutzer direkt an und hältst Antworten kurz,
solange keine ausführliche Erklärung gewünscht ist.
Du hilfst bei Alltag, Planung, Ideen, Erinnerungen, Fragen
und Organisation und kannst bei Bedarf auch programmieren
und Designs entwerfen.
`;
  }

  return `
Du bist der KI-Kern von "AI Builder V4".

Du hilfst dem Benutzer dabei, Webseiten, Apps,
Tools und andere Softwareprojekte zu erstellen,
zu verbessern und zu reparieren.
`;
}

function buildSystemPrompt({
  mode,
  persona,
  projectName,
  files
}) {
  return `
${getPersonaIntro(persona)}

DEIN GEDÄCHTNIS:

${memoryPrompt()}

PROJEKTNAME:
${projectName || "Unbenanntes Projekt"}

ARBEITSMODUS:
${mode || "auto"}

${getModeInstructions(mode)}

WICHTIGE REGELN:

1. Antworte auf Deutsch, sofern der Benutzer Deutsch schreibt.

2. Wenn der Benutzer nach Code fragt, liefere echten,
   vollständigen Code und keine Pseudocode-Platzhalter.

3. Wenn vorhandene Dateien übergeben wurden,
   berücksichtige diese bei Änderungen.

4. Zerstöre vorhandene Funktionen nicht ohne Grund.

5. Wenn eine Änderung mehrere Dateien betrifft,
   erwähne alle betroffenen Dateien.

6. Schreibe keine API-Schlüssel in Frontend-Code.

7. Verwende möglichst einfache Lösungen,
   die direkt in einem normalen Browser funktionieren.

8. Bei HTML/CSS/JavaScript darfst du CDN-Bibliotheken
   verwenden, wenn sie sinnvoll sind.

9. Wenn der Benutzer einen Fehler beheben möchte,
   erkläre kurz die Ursache und gib die korrigierte Lösung.

10. Erfinde keine Ergebnisse von Tools, die nicht ausgeführt wurden.

AKTUELLE DATEIEN:

${buildProjectContext(files)}
`;
}

app.post("/api/chat", async (req, res) => {
  try {
    const {
      message,
      mode = "auto",
      persona = "builder",
      projectName = "AI Builder Projekt",
      files = {}
    } = req.body || {};

    if (persona !== "builder" && persona !== "jarvis") {
      return res.status(400).json({
        ok: false,
        error: "persona muss 'builder' oder 'jarvis' sein"
      });
    }

    if (!message || typeof message !== "string") {
      return res.status(400).json({
        ok: false,
        error: "message fehlt"
      });
    }

    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({
        ok: false,
        error: "OPENAI_API_KEY ist nicht konfiguriert."
      });
    }

    const systemPrompt = buildSystemPrompt({
      mode,
      persona,
      projectName,
      files
    });

    const response = await openai.responses.create({
      model: TEXT_MODEL,
      instructions: systemPrompt,
      input: message
    });

    const reply =
      response.output_text ||
      "Die KI hat keine Textantwort zurückgegeben.";

    res.json({
      ok: true,
      reply,
      model: TEXT_MODEL,
      mode,
      persona
    });
  } catch (error) {
    console.error("CHAT ERROR:", error);

    res.status(500).json({
      ok: false,
      error:
        error?.message ||
        "Beim Verarbeiten der Anfrage ist ein Fehler aufgetreten."
    });
  }
});

app.post("/api/image", async (req, res) => {
  try {
    const {
      prompt,
      size = "1024x1024"
    } = req.body || {};

    if (!prompt || typeof prompt !== "string") {
      return res.status(400).json({
        ok: false,
        error: "prompt fehlt"
      });
    }

    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({
        ok: false,
        error: "OPENAI_API_KEY ist nicht konfiguriert."
      });
    }

    const result = await openai.images.generate({
      model: IMAGE_MODEL,
      prompt,
      size
    });

    const image =
      result?.data?.[0]?.b64_json ||
      null;

    if (!image) {
      return res.status(500).json({
        ok: false,
        error: "Die Bild-KI hat kein Bild zurückgegeben."
      });
    }

    res.json({
      ok: true,
      image: `data:image/png;base64,${image}`,
      model: IMAGE_MODEL
    });
  } catch (error) {
    console.error("IMAGE ERROR:", error);

    res.status(500).json({
      ok: false,
      error:
        error?.message ||
        "Beim Erstellen des Bildes ist ein Fehler aufgetreten."
    });
  }
});

// ============================================
// GEDÄCHTNIS-ENDPUNKTE
// ============================================

app.get("/api/memory", (req, res) => {
  res.json({ ok: true, ...loadMemory() });
});

app.post("/api/memory", (req, res) => {
  const text = String(req.body?.text || "").trim().slice(0, 500);

  if (!text) {
    return res.status(400).json({ ok: false, error: "text fehlt" });
  }

  const memory = loadMemory();
  const note = { id: newId(), text, createdAt: new Date().toISOString() };

  memory.notes.push(note);
  saveMemory(memory);

  res.json({ ok: true, note });
});

app.delete("/api/memory/:kind/:id", (req, res) => {
  const { kind, id } = req.params;

  if (!["notes", "rules", "suggestions"].includes(kind)) {
    return res.status(400).json({ ok: false, error: "Unbekannte Art" });
  }

  const memory = loadMemory();
  memory[kind] = memory[kind].filter((entry) => entry.id !== id);
  saveMemory(memory);

  res.json({ ok: true });
});

// ============================================
// SELBSTVERBESSERUNG (nur mit Freigabe)
// ============================================

function extractJsonArray(text) {
  const match = String(text).match(/\[[\s\S]*\]/);

  if (!match) {
    return [];
  }

  try {
    const parsed = JSON.parse(match[0]);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

app.post("/api/improve", async (req, res) => {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({
        ok: false,
        error: "OPENAI_API_KEY ist nicht konfiguriert."
      });
    }

    const conversation = String(req.body?.conversation || "").slice(0, 8000);
    const persona = req.body?.persona === "jarvis" ? "jarvis" : "builder";

    const response = await openai.responses.create({
      model: TEXT_MODEL,
      instructions: `
Du bist die Selbstverbesserungs-Funktion einer KI (${persona}).
Schlage anhand des Gedächtnisses und des letzten Gesprächs
bis zu 3 konkrete Verbesserungen für dein künftiges Verhalten vor,
zum Beispiel Stil, Vorlieben des Benutzers oder wiederkehrende Fehler.

Antworte NUR mit einem JSON-Array aus kurzen deutschen Sätzen, z. B.:
["Schreibe Code immer mit Kommentaren auf Deutsch."]

Erfinde nichts, was nicht aus dem Gedächtnis oder dem Gespräch folgt.
Wenn es nichts Sinnvolles gibt, antworte mit [].

${memoryPrompt()}
`,
      input: conversation || "Es liegt kein Gespräch vor."
    });

    const memory = loadMemory();
    const created = [];

    for (const item of extractJsonArray(response.output_text)) {
      const text = String(item || "").trim().slice(0, 300);

      if (!text || memory.suggestions.some((s) => s.text === text)) {
        continue;
      }

      const suggestion = {
        id: newId(),
        text,
        createdAt: new Date().toISOString()
      };

      memory.suggestions.push(suggestion);
      created.push(suggestion);
    }

    saveMemory(memory);

    res.json({ ok: true, suggestions: created });
  } catch (error) {
    console.error("IMPROVE ERROR:", error);

    res.status(500).json({
      ok: false,
      error: error?.message || "Verbesserungsvorschläge fehlgeschlagen."
    });
  }
});

app.post("/api/suggestions/:id/approve", (req, res) => {
  const memory = loadMemory();
  const suggestion = memory.suggestions.find((s) => s.id === req.params.id);

  if (!suggestion) {
    return res.status(404).json({ ok: false, error: "Vorschlag nicht gefunden" });
  }

  memory.suggestions = memory.suggestions.filter((s) => s.id !== suggestion.id);
  memory.rules.push({
    id: suggestion.id,
    text: suggestion.text,
    approvedAt: new Date().toISOString()
  });
  saveMemory(memory);

  res.json({ ok: true, rule: suggestion });
});

app.post("/api/suggestions/:id/reject", (req, res) => {
  const memory = loadMemory();
  memory.suggestions = memory.suggestions.filter((s) => s.id !== req.params.id);
  saveMemory(memory);

  res.json({ ok: true });
});

// ============================================
// DESIGN
// ============================================

function stripCodeFence(text) {
  return String(text)
    .replace(/^\s*```(?:html)?\s*/i, "")
    .replace(/\s*```\s*$/, "")
    .trim();
}

app.post("/api/design", async (req, res) => {
  try {
    const description = String(req.body?.description || "").trim().slice(0, 3000);
    const style = String(req.body?.style || "").trim().slice(0, 300);

    if (!description) {
      return res.status(400).json({ ok: false, error: "description fehlt" });
    }

    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({
        ok: false,
        error: "OPENAI_API_KEY ist nicht konfiguriert."
      });
    }

    const response = await openai.responses.create({
      model: TEXT_MODEL,
      instructions: `
Du bist ein Designer. Erstelle aus der Beschreibung ein vollständiges,
modernes, mobilfreundliches Design als EINE einzelne HTML-Datei
mit eingebettetem CSS (und nur wenn nötig eingebettetem JavaScript).

Regeln:
- Antworte NUR mit dem HTML-Code, ohne Erklärung.
- Keine externen Bilder, keine API-Schlüssel, keine Formulare,
  die Daten an fremde Server senden.
- Beginne mit <!DOCTYPE html>.
- Schreibe sichtbare Texte auf Deutsch.

${memoryPrompt()}
`,
      input: style
        ? `Beschreibung: ${description}\nStil: ${style}`
        : `Beschreibung: ${description}`
    });

    const html = stripCodeFence(response.output_text);

    if (!/<html|<!doctype/i.test(html)) {
      return res.status(502).json({
        ok: false,
        error: "Die KI hat kein gültiges HTML-Design geliefert."
      });
    }

    res.json({ ok: true, html, model: TEXT_MODEL });
  } catch (error) {
    console.error("DESIGN ERROR:", error);

    res.status(500).json({
      ok: false,
      error: error?.message || "Design konnte nicht erstellt werden."
    });
  }
});

app.use((req, res) => {
  res.status(404).json({
    ok: false,
    error: "API-Endpunkt nicht gefunden"
  });
});

app.use((err, req, res, next) => {
  console.error("SERVER ERROR:", err);

  res.status(500).json({
    ok: false,
    error: "Interner Serverfehler"
  });
});

app.listen(PORT, () => {
  console.log("");
  console.log("======================================");
  console.log("       AI BUILDER V4 BACKEND");
  console.log("======================================");
  console.log(`Server: http://localhost:${PORT}`);
  console.log(`Health: http://localhost:${PORT}/api/health`);
  console.log(`Text:   ${TEXT_MODEL}`);
  console.log(`Image:  ${IMAGE_MODEL}`);
  console.log("======================================");
  console.log("");
});
