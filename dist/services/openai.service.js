import Cerebras from '@cerebras/cerebras_cloud_sdk';
import Groq from 'groq-sdk';
import dotenv from 'dotenv';
import { TaskService } from './task.service.js';
dotenv.config();
const taskService = new TaskService();
export class OpenAIService {
    ai;
    groq;
    defaultPersonality;
    model;
    groqModel;
    constructor() {
        console.log('Initializing AI Service with Cerebras SDK...');
        this.ai = new Cerebras({
            apiKey: process.env.CEREBRAS_API_KEY,
        });
        if (process.env.GROQ_API_KEY) {
            console.log('Initializing Groq SDK as fallback...');
            this.groq = new Groq({
                apiKey: process.env.GROQ_API_KEY,
            });
        }
        // Use gpt-oss-120b as it is the current migration target for intelligence
        this.model = process.env.AI_MODEL || 'gpt-oss-120b';
        this.groqModel = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
        this.defaultPersonality = process.env.AI_PERSONALITY || "You are a friendly, natural, and proactive personal assistant.";
    }
    async generateResponse(contactId, history, currentMessage, customPrompt) {
        const personality = this.defaultPersonality + (customPrompt ? `\n\nAdditional instructions for this specific contact: ${customPrompt}` : "");
        const userPrompt = currentMessage.trim() || "(The user sent an empty message or a media file. Please respond based on the conversation history.)";
        const messages = [
            { role: 'system', content: personality },
            ...history.map(m => ({ role: m.role, content: m.content })),
            { role: 'user', content: userPrompt }
        ];
        try {
            console.log(`--- Requesting Cerebras (${this.model}) for ${contactId} ---`);
            const response = await this.ai.chat.completions.create({
                model: this.model,
                messages: messages,
            });
            return response.choices[0]?.message?.content || "I'm not sure how to respond to that.";
        }
        catch (error) {
            console.error("Cerebras Service ERROR:", error.message || error);
            if (this.groq) {
                try {
                    console.log(`--- Falling back to Groq (${this.groqModel}) for ${contactId} ---`);
                    const response = await this.groq.chat.completions.create({
                        model: this.groqModel,
                        messages: messages,
                    });
                    return response.choices[0]?.message?.content || "I'm not sure how to respond to that.";
                }
                catch (groqError) {
                    console.error("Groq Fallback ERROR:", groqError.message || groqError);
                }
            }
            if (error.status === 401)
                return "System Error: Invalid Cerebras API Key.";
            return "Sorry, I'm having a bit of a brain fog right now.";
        }
    }
}
