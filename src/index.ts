import './setup_error_handling.js';
import pkg from 'whatsapp-web.js';
const { Client, LocalAuth } = pkg;
import qrcode from 'qrcode-terminal';
import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import open from 'open';
import { MemoryService, ChatMessage } from './services/memory.service.js';
import { OpenAIService } from './services/openai.service.js';
import util from 'util';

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
    puppeteer: {
        headless: false,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--remote-allow-origins=*'
        ],
    },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
});

let isWhatsAppReady = false;

// Function to ensure operations only happen when ready
const ensureReady = async () => {
    if (!isWhatsAppReady) {
        throw new Error('WhatsApp is not ready yet.');
    }
};

// API ROUTES
app.get('/api/status', (req, res) => res.json({ ready: isWhatsAppReady }));

app.get('/api/authorized', async (req, res) => {
    try {
        const configs = await memoryService.getConfigs();
        res.json(configs);
    } catch (err) {
        res.status(500).json({ error: 'Failed' });
    }
});

app.get('/api/history/:id', async (req, res) => {
    try {
        const history = await memoryService.getHistory(req.params.id, 15);
        res.json(history);
    } catch (err) {
        console.error('History Fetch Error:', err);
        res.status(500).json({ error: 'Failed' });
    }
});

app.get('/api/contacts', async (req, res) => {
    if (!isWhatsAppReady) return res.status(503).json({ error: 'WhatsApp connecting' });
    try {
        const contacts = await client.getContacts();
        const authorized = await memoryService.getConfigs();
        const authIds = Object.keys(authorized);
        
        const filtered = contacts.filter(c => c.isMyContact || c.isGroup || authIds.includes(c.id._serialized));
        res.json(filtered.map(c => ({
            id: c.id._serialized,
            name: c.name,
            pushname: c.pushname
        })));
    } catch (err) { res.status(500).json({ error: 'Failed' }); }
});

app.post('/api/authorized', async (req, res) => {
    const { contactId, instructions } = req.body;
    if (contactId) {
        await memoryService.saveConfig(contactId, instructions || '');
        res.json({ success: true });
    } else res.status(400).send();
});

app.delete('/api/authorized', async (req, res) => {
    if (req.body.contactId) {
        await memoryService.deleteConfig(req.body.contactId);
        res.json({ success: true });
    } else res.status(400).send();
});

app.post('/api/initiate', async (req, res) => {
    try {
        const { contactId } = req.body;
        const configs = await memoryService.getConfigs();
        const config = configs[contactId] || { instructions: '', isEnabled: true };
        
        let chat;
        try {
            chat = await client.getChatById(contactId);
            if (chat) await chat.sendStateTyping();
        } catch (chatErr) {
            console.warn('Failed to get chat by ID or send typing state:', chatErr);
        }
        
        let history: ChatMessage[] = [];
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
            } catch (fetchErr) {
                console.warn('Failed to fetch WhatsApp messages, falling back to local history:', fetchErr);
                history = await memoryService.getHistory(contactId, 20);
            }
        } else {
            console.log('Chat not available or fetchMessages not supported, using local history.');
            history = await memoryService.getHistory(contactId, 20);
        }

        const greetingContext = history.length > 0 
            ? "Reconnect with this person. Use the provided conversation history to make it natural. If there's a pending question or topic, address it." 
            : "Say hello and start a natural conversation. Be human-like and proactive.";
            
        const response = await openaiService.generateResponse(contactId, history, greetingContext, config.instructions);
        await client.sendMessage(contactId, response);
        await memoryService.addMessage(contactId, 'assistant', response);
        if (chat) await chat.clearState();
        res.json({ success: true });
    } catch (err) { 
        console.error('Initiation error:', err);
        res.status(500).json({ error: 'Failed to initiate' }); 
    }
});

// START EXPRESS
app.listen(Number(PORT), '127.0.0.1', () => {
    console.log(`🚀 Dashboard: http://localhost:${PORT}`);
    open(`http://localhost:${PORT}`).catch(() => {});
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
    if (msg.from === 'status@broadcast' || msg.fromMe) return;

    const configs = await memoryService.getConfigs();
    let config = configs[msg.from];
    
    // If no config found, use a default one to ensure we respond
    if (!config) {
        config = { instructions: '', isEnabled: true };
    }
    
    if (!config.isEnabled) return;

    try {
        const chat = await msg.getChat();
        // NEW CHECK: Ignore messages from groups
        if (chat.isGroup) {
            console.log(`Ignoring message from group: ${chat.id._serialized}`);
            return;
        }
        // Check for admin delete command ONLY if it's a direct message to the bot.
        // The command format is '!admin_delete_group_msg <group_jid> <message_id>'
        const commandPrefix = '!admin_delete_group_msg ';
        if (!chat.isGroup && msg.body.startsWith(commandPrefix)) {
            const commandContent = msg.body.substring(commandPrefix.length);
            const parts = commandContent.split(' ');
            if (parts.length === 2) {
                const groupId = parts[0];
                const messageId = parts[1];

                try {
                    // Get the group chat object by ID
                    const groupChat = await client.getChatById(groupId);
                    if (!groupChat || !groupChat.isGroup) {
                        await msg.reply("Error: Invalid group ID provided or it's not a group.");
                        return;
                    }

                    // Get the message by ID from the group chat
                    const messageToDelete = await groupChat.getMessageById(messageId);
                    
                    // Check if the message exists and was sent by this bot ('fromMe' is true for bot's own messages)
                    if (messageToDelete && messageToDelete.fromMe) {
                        await messageToDelete.delete(true); // Delete for everyone in the group
                        await msg.reply(`Successfully deleted message ${messageId} from group ${groupId}.`);
                    } else {
                        await msg.reply("Error: Message not found, not sent by this bot, or invalid message ID.");
                    }
                } catch (e: any) {
                    console.error("Error processing delete command:", e);
                    await msg.reply(`An error occurred during deletion: ${e.message || e}`);
                }
            } else {
                await msg.reply(`Invalid command format. Use: ${commandPrefix}<group_jid> <message_id>`);
            }
            // Command processed, return to prevent further AI response for this message.
            return;
        }

        // General restriction: Do not chat in groups.
        // If it's a group chat (and not a handled command, which are only processed in DMs), ignore.
        if (chat.isGroup) {
            console.log(`Ignoring message from group: ${chat.id._serialized}`);
            return;
        }
        
        // If it's a DM and not a command, proceed with normal AI interaction.
        if (chat) await chat.sendStateTyping();
        
        let history: ChatMessage[] = [];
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
            } catch (fetchErr) {
                console.warn('Failed to fetch WhatsApp messages, falling back to local history:', fetchErr);
                history = await memoryService.getHistory(msg.from, 20);
            }
        } else {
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
    } catch (e) { 
        console.error('Message handling error:', e); 
    }
});

console.log('Initializing WhatsApp Client...');
client.initialize().catch(err => {
    console.error('INITIALIZATION ERROR:', err);
});
