import * as fs from 'fs';
import * as path from 'path';
import { URI } from 'vscode-uri';

export class RuleParser {
    
    // Cache rules per workspace folder to avoid reading disk on every keystroke
    private ruleCache: Map<string, string[]> = new Map();

    public clearCache() {
        this.ruleCache.clear();
    }

    public async getRules(docUri: string): Promise<string[]> {
        const workspaceFolder = this.getWorkspaceFolder(docUri);
        // console.log(`[RuleParser] Looking for rules for ${docUri}. Root found: ${workspaceFolder}`);
        if (!workspaceFolder) {
            return [];
        }

        if (this.ruleCache.has(workspaceFolder)) {
            // console.log(`[RuleParser] Cache hit for ${workspaceFolder}`);
            return this.ruleCache.get(workspaceFolder) || [];
        }

        const rules = await this.readRulesFromDisk(workspaceFolder);
        // console.log(`[RuleParser] Rules found in ${workspaceFolder}: ${rules.length}`);
        this.ruleCache.set(workspaceFolder, rules);
        return rules;
    }

    private getWorkspaceFolder(docUri: string): string | null {
        // Simple implementation: convert URI to fsPath and traverse up or use known workspace roots?
        // Since we don't have easy access to connection.workspace.folders here without passing it in,
        // we'll do a simple file system traverse up for now.
        try {
            const parsed = URI.parse(docUri);
            if (parsed.scheme !== 'file') return null;
            
            let currentDir = path.dirname(parsed.fsPath);
            const root = path.parse(currentDir).root;

            while (currentDir !== root) {
                if (fs.existsSync(path.join(currentDir, '.semantica'))) {
                    return currentDir;
                }
                if (fs.existsSync(path.join(currentDir, 'memory-bank', 'systemPatterns.md'))) {
                    return currentDir;
                }
                 // stop if node_modules or .git to prevent going too far up user's machine
                if (fs.existsSync(path.join(currentDir, '.git'))) {
                    // check one last time here, otherwise return this as the likely root
                    if (fs.existsSync(path.join(currentDir, '.semantica'))) return currentDir;
                    return currentDir; // assume git root is workspace root
                }
                currentDir = path.dirname(currentDir);
            }
        } catch (e) {
            return null;
        }
        return null;
    }

    private async readRulesFromDisk(folderPath: string): Promise<string[]> {
        let content = '';
        const sentinelPath = path.join(folderPath, '.semantica');
        const systemPatternsPath = path.join(folderPath, 'memory-bank', 'systemPatterns.md');

        if (fs.existsSync(sentinelPath)) {
            content = fs.readFileSync(sentinelPath, 'utf-8');
        } else if (fs.existsSync(systemPatternsPath)) {
            content = fs.readFileSync(systemPatternsPath, 'utf-8');
        } else {
            return [];
        }

        return this.parseMarkdown(content);
    }

    private parseMarkdown(content: string): string[] {
        // Look for list items that look like rules.
        // Supports:
        // - Rule
        // * Rule
        // 1. Rule
        const lines = content.split('\n');
        const rules: string[] = [];
        const listRegex = /^(\s*[-*]|\s*\d+\.)\s+(.+)$/;

        for (const line of lines) {
            const trimmed = line.trim();
            const match = trimmed.match(listRegex);
            
            if (match) {
                const rule = match[2].trim();
                // Filter out short garbage or common headers if misidentified
                if (rule.length > 5 && !rule.toLowerCase().startsWith('todo')) { 
                    rules.push(rule);
                }
            }
        }
        return rules;
    }
}
