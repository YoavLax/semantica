import { Connection } from 'vscode-languageserver/node';

export interface Violation {
    message: string;
    lineNumber: number; // 0-indexed
    severity: 'error' | 'warning';
}

export interface FixSuggestion {
    title: string;
    newText: string;
}

export class LLMService {
    private connection: Connection;

    constructor(connection: Connection) {
        this.connection = connection;
    }
    
    public async validate(code: string, rules: string[]): Promise<Violation[]> {
        if (!rules || rules.length === 0) return [];
        
        const systemPrompt = `You are a strict code reviewer. 
        You will be given a set of RULES and a code snippet.
        You must identify if the code violates any of the rules.
        
        Return a Strict JSON object: { "violations": [ { "lineNumber": number, "message": string, "severity": "error"|"warning" } ] }
        If no violations, return { "violations": [] }.
        The lineNumber should be 0-indexed relative to the snippet.
        Do NOT wrap the JSON in markdown code blocks.
        `;

        const userPrompt = `
        RULES:
        ${rules.map((r, i) => `${i+1}. ${r}`).join('\n')}

        CODE:
        ${code}
        `;

        try {
            const response = await this.connection.sendRequest('semantica/aiRequest', {
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                ]
            }) as { content?: string, error?: string };

            if (response.error) {
                console.error("LLM Error:", response.error);
                return [];
            }   

            const content = response.content;
            if (!content) return [];
            
            // Clean markdown if present
            const cleanContent = content.replace(/```json/g, '').replace(/```/g, '').trim();

            const result = JSON.parse(cleanContent);
            return result.violations || [];

        } catch (error) {
            console.error("LLM Service Error", error);
            return [];
        }
    }

    public async generateFix(code: string, violationMsg: string, rules: string[]): Promise<FixSuggestion | null> {
         const systemPrompt = `You are an expert developer fixing a code violation.
        You will be provided with a snippet of code, a VIOLATION MESSAGE, and the RULES.
        
        Your goal is to provide a single, corrected version of the code that fixes the violation while preserving the original intent.
        
        Return a Strict JSON object: { "title": "Short Description of Fix", "newText": "The corrected code string" }
        Do NOT wrap the JSON in markdown code blocks.
        `;

        const userPrompt = `
        VIOLATION: ${violationMsg}
        
        CONTEXT RULES:
        ${rules.map((r, i) => `${i+1}. ${r}`).join('\n')}

        BAD CODE:
        ${code}
        `;

        try {
            const response = await this.connection.sendRequest('semantica/aiRequest', {
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                ]
            }) as { content?: string, error?: string };

            if (response.error) {
                console.error("LLM Fix Error:", response.error);
                return null;
            }

            const content = response.content;
            if (!content) return null;
            
             // Clean markdown if present
             const cleanContent = content.replace(/```json/g, '').replace(/```/g, '').trim();

            const result = JSON.parse(cleanContent);
            return {
                title: result.title,
                newText: result.newText
            };

        } catch (error) {
            console.error("LLM Fix Service Error", error);
            return null;
        }
    }

    public async fixAll(code: string, violations: Violation[], rules: string[]): Promise<string | null> {
        if (violations.length === 0) return code;

        const systemPrompt = `You are an expert developer.
        You will be provided with a file content, a list of VIOLATIONS found in that file, and the RULES.
        
        Your task is to fix ALL violations in the code.
        Return ONLY the full corrected code. 
        Do not wrap in markdown blocks if possible, or I will strip them.
        Do not include explanations.
        `;

        const userPrompt = `
        RULES:
        ${rules.map((r, i) => `${i+1}. ${r}`).join('\n')}

        VIOLATIONS:
        ${violations.map(v => `- Line ${v.lineNumber + 1}: ${v.message}`).join('\n')}

        CODE:
        ${code}
        `;

        try {
            const response = await this.connection.sendRequest('semantica/aiRequest', {
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                ]
            }) as { content?: string, error?: string };

            if (response.error || !response.content) {
                return null;
            }

            // Clean markdown
            let content = response.content.trim();
            if (content.startsWith('```')) {
                const lines = content.split('\n');
                if (lines[0].startsWith('```')) lines.shift();
                if (lines[lines.length-1].startsWith('```')) lines.pop();
                content = lines.join('\n');
            }
            return content;

        } catch (error) {
            console.error("LLM FixAll Error", error);
            return null;
        }
    }
}
