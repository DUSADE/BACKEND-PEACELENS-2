const express = require('express');
const cors = require('cors');
const OpenAI = require('openai');
const { stripHtml } = require('string-strip-html');

const OPENROUTER_API_KEY = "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"; 
const MODEL_NAME = "x-ai/grok-4.1-fast:free";
const PORT = 8000;

class OpenRouterClient {
    constructor(apiKey, modelName, port) {
        if (!apiKey) {
            throw new Error("OPENROUTER_API_KEY harus disediakan.");
        }
        
        this.MODEL_NAME = modelName;
        
        // Inisialisasi Client OpenAI yang diarahkan ke OpenRouter
        this.client = new OpenAI({
            baseURL: "https://openrouter.ai/api/v1",
            apiKey: apiKey,
            // Mengatur Header Default
            defaultHeaders: {
                "HTTP-Referer": `http://localhost:${port}`, 
                "X-Title": "PeaceLens Backend",
            },
        });
    }

    //Mengirim permintaan analisis multimodal ke OpenRouter API.
    async analyze(userPrompt, imageUrl, systemPrompt) {
        try {
            console.log(`--- Mengirim request ke OpenRouter (Model: ${this.MODEL_NAME}) ---`);

            const completion = await this.client.chat.completions.create({
                model: this.MODEL_NAME,
                messages: [
                    {
                        "role": "system",
                        "content": systemPrompt
                    },
                    {
                        "role": "user",
                        "content": [
                            { "type": "text", "text": userPrompt },
                            { "type": "image_url", "image_url": { "url": imageUrl } }
                        ]
                    }
                ]
            });

            return completion.choices[0].message.content;

        } catch (e) {
            // Menangani Error API spesifik
            const status = e.status || (e.name === 'APIError' ? 503 : 500);
            const message = `Kesalahan Komunikasi API OpenRouter: ${e.message}`;
            
            const error = new Error(message);
            error.status = status;
            throw error;
        }
    }
}

//Mengekstrak objek JSON dari string dengan toleransi terhadap format markdown.
function extractJsonFromMarkdown(text) {
    if (!text) return null;

    let jsonContent = null;
    let match;

    match = text.match(/```json\s*(\{[\s\S]*?\}\s*)```/);
    if (!match) {
        match = text.match(/```\s*(\{[\s\S]*?\}\s*)```/);
    }
    
    if (match) {
        jsonContent = match[1].trim();
    } else {
        try {
            const start = text.indexOf('{');
            const end = text.lastIndexOf('}');
            if (start !== -1 && end !== -1 && end > start) {
                jsonContent = text.substring(start, end + 1);
            }
        } catch (e) { /* silent */ }
    }

    if (jsonContent) {
        try {
            return JSON.parse(jsonContent);
        } catch (e) {
            console.error(`!!! Gagal Parse JSON: ${e.message} | Konten: ${jsonContent.substring(0, 200)}...`);
            return null;
        }
    }

    return null;
}

class AnalysisService {
    // Dependency Injection (DIP): Menerima client API sebagai dependency
    constructor(openRouterClientInstance) {
        this.openRouterClient = openRouterClientInstance;
        this.SYSTEM_PROMPT = `
            Kamu adalah sistem AI keamanan bernama 'PeaceLens'. Tugasmu adalah menganalisis gambar kerumunan atau situasi publik untuk mendeteksi potensi bahaya.
            KEMBALIKAN HANYA JSON VALID. JANGAN ADA TEKS LAIN DI LUAR JSON. JANGAN GUNAKAN BLOCK MARKDOWN.
        `;
        this.USER_PROMPT = `
            Analisis gambar ini dan kembalikan format JSON dengan struktur berikut:
            {
                "riot_score": (integer 0-100, berikan skor tinggi jika ada api, senjata, darah, atau kekerasan aktif),
                "riot_level": (string, pilih satu: "none", "low", "medium", "high", "extreme"),
                "explanation": (string, satu kalimat ringkasan singkat status keamanan dalam Bahasa Indonesia),
                "photo_explanation": (string, PARAGRAF DESKRIPTIF PANJANG dalam Bahasa Indonesia (minimal 3 kalimat). Jelaskan secara rinci visual, ekspresi, dan objek.),
                "indicator_probs": {
                    "fire": (float 0.0 - 1.0),
                    "weapons": (float 0.0 - 1.0),
                    "violence": (float 0.0 - 1.0),
                    "panic": (float 0.0 - 1.0)
                }
            }
        `;
    }

    /**
     * Fungsi inti yang menangani orkestrasi AI, parsing, dan validasi data.
     * @param {string} base64Image - Data gambar dalam format Base64.
     */
    async analyzeImage(base64Image) {
        if (!base64Image) {
            const error = new Error("Data gambar Base64 kosong.");
            error.status = 400;
            throw error;
        }
        
        // Memastikan format data URI
        const image_url = base64Image.startsWith("data:image") ? 
                            base64Image : 
                            `data:image/jpeg;base64,${base64Image}`;

        // 1. Panggil modul tingkat rendah (OpenRouterClient)
        const responseContent = await this.openRouterClient.analyze(
            this.USER_PROMPT, 
            image_url, 
            this.SYSTEM_PROMPT
        );
        
        // 2. Parsing dan Validasi menggunakan utility function
        const data = extractJsonFromMarkdown(responseContent);
        
        if (!data) {
            const error = new Error("Gagal memproses respons AI (Parsing Data): Gagal mem-parse JSON.");
            error.status = 500;
            throw error;
        }

        // 3. Mapping dan Fallback Data
        const indicator_probs_raw = data.indicator_probs || {};
        
        const indicator_probs = {
            fire: parseFloat(indicator_probs_raw.fire || 0.0),
            weapons: parseFloat(indicator_probs_raw.weapons || 0.0),
            violence: parseFloat(indicator_probs_raw.violence || 0.0),
            panic: parseFloat(indicator_probs_raw.panic || 0.0)
        };
        
        let p_expl = data.photo_explanation || "";
        if (!p_expl || p_expl.length < 10) {
            p_expl = data.explanation || "Analisis selesai namun tidak ada deskripsi detail dari AI.";
        }

        return {
            riot_score: parseInt(data.riot_score) || 0,
            riot_level: data.riot_level || "none",
            explanation: data.explanation || "Gagal mengambil ringkasan.",
            photo_explanation: p_expl,
            indicator_probs: indicator_probs
        };
    }
}

//INISIALISASI DEPENDENSI (Dependency Injection)

// 1. Inisialisasi Modul Tingkat Rendah (API Client)
const openRouterClientInstance = new OpenRouterClient(OPENROUTER_API_KEY, MODEL_NAME, PORT);

// 2. Inisialisasi Modul Tingkat Tinggi (Service Logika Bisnis)
const analysisService = new AnalysisService(openRouterClientInstance);

//EXPRESS SETUP
const app = express();

app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '50mb' }));

//ENDPOINTS

app.post("/analyze", async (req, res) => {
    
    const { image_base64 } = req.body;

    try {
        // Panggil Service (Modul Tingkat Tinggi)
        const result = await analysisService.analyzeImage(image_base64);
        
        return res.status(200).json({ output: result });
        
    } catch (error) {
        // Menangkap error dari Service
        const status = error.status || 500;
        const detail = error.message || "Kesalahan Server Internal.";
        return res.status(status).json({ detail: detail });
    }
});
    
app.get("/", (req, res) => {
    res.status(200).json({ message: "PeaceLens Backend is Running" });
});

//SERVER START
console.log("Menjalankan server PeaceLens dengan OpenRouter...");
app.listen(PORT, () => {
    console.log(`Server berjalan di http://localhost:${PORT}`);
});