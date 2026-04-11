import './setup_error_handling.js';
import pkg from 'whatsapp-web.js';
const { Client, LocalAuth } = pkg;
import qrcode from 'qrcode-terminal';
import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import open from 'open';
import { MemoryService } from './services/memory.service.js';
import { OpenAIService } from './services/openai.service.js';
dotenv.config();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
console.log('🚀 Starting project...');
const memoryService = new MemoryService();
const openaiService = new OpenAIService();
const app = express();
const PORT = process.env.PORT || 3000;
app.use(express.json());
app.use(express.static('public'));
console.log('Building WhatsApp Client...');
const client = new Client({
    authStrategy: new LocalAuth({
        clientId: process.env.WHATSAPP_SESSION_ID || 'personal_ai_bot'
    }),
    webVersionCache: {
        type: 'remote',
        remotePath: 'https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.3000.1014739771.html',
    },
    puppeteer: {
        headless: false,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox'
        ],
    },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/111.0.0.0 Safari/537.36'
});
let isWhatsAppReady = false;
// API ROUTES
app.get('/api/status', (req, res) => res.json({ ready: isWhatsAppReady }));
app.get('/api/authorized', async (req, res) => {
    try {
        const configs = await memoryService.getConfigs();
        res.json(configs);
    }
    catch (err) {
        res.status(500).json({ error: 'Failed' });
    }
});
app.get('/api/history/:id', async (req, res) => {
    try {
        const history = await memoryService.getHistory(req.params.id, 15);
        res.json(history);
    }
    catch (err) {
        console.error('History Fetch Error:', err);
        res.status(500).json({ error: 'Failed' });
    }
});
app.get('/api/contacts', async (req, res) => {
    if (!isWhatsAppReady)
        return res.status(503).json({ error: 'WhatsApp connecting' });
    try {
        const contacts = await client.getContacts();
        res.json(contacts.filter(c => c.isMyContact || c.isGroup).map(c => ({
            id: c.id._serialized,
            name: c.name,
            pushname: c.pushname
        })));
    }
    catch (err) {
        res.status(500).json({ error: 'Failed' });
    }
});
app.post('/api/authorized', async (req, res) => {
    const { contactId, instructions } = req.body;
    if (contactId) {
        await memoryService.saveConfig(contactId, instructions || '');
        res.json({ success: true });
    }
    else
        res.status(400).send();
});
app.delete('/api/authorized', async (req, res) => {
    if (req.body.contactId) {
        await memoryService.deleteConfig(req.body.contactId);
        res.json({ success: true });
    }
    else
        res.status(400).send();
});
app.post('/api/initiate', async (req, res) => {
    try {
        const { contactId } = req.body;
        const configs = await memoryService.getConfigs();
        const config = configs[contactId] || { instructions: '', isEnabled: true };
        let chat;
        try {
            chat = await client.getChatById(contactId);
            if (chat)
                await chat.sendStateTyping();
        }
        catch (chatErr) {
            console.warn('Failed to get chat by ID or send typing state:', chatErr);
        }
        let history = [];
        if (chat && typeof chat.fetchMessages === 'function') {
            try {
                // Fetch from WhatsApp for better context
                const recentMessages = await chat.fetchMessages({ limit: 30 });
                if (Array.isArray(recentMessages)) {
                    history = recentMessages.map(m => ({
                        contactId: contactId,
                        role: m.fromMe ? 'assistant' : 'user',
                        content: m.body || '',
                        timestamp: m.timestamp * 1000
                    }));
                }
            }
            catch (fetchErr) {
                console.warn('Failed to fetch WhatsApp messages, falling back to local history:', fetchErr);
                history = await memoryService.getHistory(contactId, 20);
            }
        }
        else {
            console.log('Chat not available or fetchMessages not supported, using local history.');
            history = await memoryService.getHistory(contactId, 20);
        }
        const greetingContext = history.length > 0
            ? "Reconnect with this person. Use the provided conversation history to make it natural. If there's a pending question or topic, address it."
            : "Say hello and start a natural conversation. Be human-like and proactive.";
        const response = await openaiService.generateResponse(contactId, history, greetingContext, config.instructions);
        await client.sendMessage(contactId, response);
        await memoryService.addMessage(contactId, 'assistant', response);
        if (chat)
            await chat.clearState();
        res.json({ success: true });
    }
    catch (err) {
        console.error('Initiation error:', err);
        res.status(500).json({ error: 'Failed to initiate' });
    }
});
// START EXPRESS
app.listen(Number(PORT), '127.0.0.1', () => {
    console.log(`🚀 Dashboard: http://localhost:${PORT}`);
    open(`http://localhost:${PORT}`).catch(() => { });
});
// WHATSAPP EVENTS
client.on('qr', (qr) => {
    console.log('--- SCAN QR CODE ---');
    qrcode.generate(qr, { small: false });
});
client.on('ready', () => {
    console.log('✅ WhatsApp Ready!');
    isWhatsAppReady = true;
});
client.on('message', async (msg) => {
    // DO NOT reply to status or yourself
    if (msg.from === 'status@broadcast' || msg.fromMe)
        return;
    const configs = await memoryService.getConfigs();
    let config = configs[msg.from];
    // If no config found, use a default one to ensure we respond
    if (!config) {
        config = { instructions: '', isEnabled: true };
    }
    if (!config.isEnabled)
        return;
    try {
        const chat = await msg.getChat();
        if (chat)
            await chat.sendStateTyping();
        let history = [];
        if (chat && typeof chat.fetchMessages === 'function') {
            try {
                // Fetch recent messages from WhatsApp to ensure we have context
                // Fetching more messages for better context depth
                const recentMessages = await chat.fetchMessages({ limit: 40 });
                // Map these messages to ChatMessage format for OpenAI
                // IMPORTANT: We filter out the current message to avoid duplication in history
                if (Array.isArray(recentMessages)) {
                    history = recentMessages
                        .filter(m => m.id._serialized !== msg.id._serialized)
                        .map(m => ({
                        contactId: msg.from,
                        role: m.fromMe ? 'assistant' : 'user',
                        content: m.body || '',
                        timestamp: m.timestamp * 1000
                    }));
                }
            }
            catch (fetchErr) {
                console.warn('Failed to fetch WhatsApp messages, falling back to local history:', fetchErr);
                history = await memoryService.getHistory(msg.from, 20);
            }
        }
        else {
            history = await memoryService.getHistory(msg.from, 20);
        }
        // Add the current incoming message to our local DB
        await memoryService.addMessage(msg.from, 'user', msg.body);
        // Generate AI response with full context
        const response = await openaiService.generateResponse(msg.from, history, msg.body, config.instructions);
        // Record and send response
        await memoryService.addMessage(msg.from, 'assistant', response);
        await msg.reply(response);
        await chat.clearState();
    }
    catch (e) {
        console.error('Message handling error:', e);
    }
});
console.log('Initializing WhatsApp Client...');
client.initialize().catch(err => {
    console.error('INITIALIZATION ERROR:', err);
});
