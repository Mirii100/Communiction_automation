import { Database, open } from 'sqlite';
import sqlite3 from 'sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface ChatMessage {
    id?: number;
    contactId: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    timestamp: number;
}

export class MemoryService {
    private db?: Database;

    async init() {
        const dbPath = path.join(__dirname, '..', 'database', 'memory.db');
        this.db = await open({
            filename: dbPath,
            driver: sqlite3.Database
        });

        await this.db.exec(`
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                contactId TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                timestamp INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS configs (
                contactId TEXT PRIMARY KEY,
                instructions TEXT,
                isEnabled INTEGER DEFAULT 1
            );
        `);
    }

    async saveConfig(contactId: string, instructions: string, isEnabled: boolean = true) {
        if (!this.db) await this.init();
        await this.db!.run(
            'INSERT OR REPLACE INTO configs (contactId, instructions, isEnabled) VALUES (?, ?, ?)',
            [contactId, instructions, isEnabled ? 1 : 0]
        );
    }

    async deleteConfig(contactId: string) {
        if (!this.db) await this.init();
        await this.db!.run('DELETE FROM configs WHERE contactId = ?', [contactId]);
    }

    async getConfigs(): Promise<Record<string, { instructions: string, isEnabled: boolean }>> {
        if (!this.db) await this.init();
        const rows = await this.db!.all('SELECT * FROM configs');
        const configs: Record<string, any> = {};
        rows.forEach(row => {
            configs[row.contactId] = { instructions: row.instructions, isEnabled: !!row.isEnabled };
        });
        return configs;
    }

    async addMessage(contactId: string, role: 'user' | 'assistant' | 'system', content: string) {
        if (!this.db) await this.init();
        await this.db!.run(
            'INSERT INTO messages (contactId, role, content, timestamp) VALUES (?, ?, ?, ?)',
            [contactId, role, content, Date.now()]
        );
    }

    async getHistory(contactId: string, limit: number = 20): Promise<ChatMessage[]> {
        if (!this.db) await this.init();
        const rows = await this.db!.all<ChatMessage[]>(
            'SELECT role, content FROM messages WHERE contactId = ? ORDER BY timestamp DESC LIMIT ?',
            [contactId, limit]
        );
        return rows.reverse();
    }

    async clearHistory(contactId: string) {
        if (!this.db) await this.init();
        await this.db!.run('DELETE FROM messages WHERE contactId = ?', [contactId]);
    }
}
