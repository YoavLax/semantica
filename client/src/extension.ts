import * as path from 'path';
import * as vscode from 'vscode';
import { workspace, ExtensionContext } from 'vscode';

import {
	LanguageClient,
	LanguageClientOptions,
	ServerOptions,
	TransportKind
} from 'vscode-languageclient/node';

let client: LanguageClient;

export function activate(context: ExtensionContext) {
	// The server is implemented in node
	// In dev mode, the server is a sibling folder ../server
	// But context.asAbsolutePath is relative to the client folder.
	// We need to point to the server location on disk.
	const serverModule = context.asAbsolutePath(
		path.join('server', 'out', 'src', 'server.js')
	);

	// If the extension is launched in debug mode then the debug server options are used
	// Otherwise the run options are used
	const serverOptions: ServerOptions = {
		run: { module: serverModule, transport: TransportKind.ipc },
		debug: {
			module: serverModule,
			transport: TransportKind.ipc,
		}
	};

	// Options to control the language client
	const clientOptions: LanguageClientOptions = {
		// Register the server for plain text documents
		documentSelector: [
            { scheme: 'file', language: 'javascript' },
            { scheme: 'file', language: 'typescript' },
            { scheme: 'file', language: 'python' },
            { scheme: 'file', language: 'java' },
            { scheme: 'file', language: 'csharp' },
            { scheme: 'file', language: 'go' },
            { scheme: 'file', language: 'rust' },
            { scheme: 'file', language: 'c' },
            { scheme: 'file', language: 'cpp' }
        ],
		synchronize: {
			// Notify the server about file changes to '.semantica' files contained in the workspace
			fileEvents: workspace.createFileSystemWatcher('**/.semantica')
		}
	};

	// Create the language client and start the client.
	client = new LanguageClient(
		'semantica',
		'Semantica Language Server',
		serverOptions,
		clientOptions
	);

	// Start the client. This will also launch the server
	client.start().then(() => {
        // Register the AI handler
        client.onRequest('semantica/aiRequest', async (params: any) => {
            try {
                // Select Copilot model
                const models = await vscode.lm.selectChatModels({ vendor: 'copilot', family: 'gpt-4' });
                let model = models[0];
                
                if (!model) {
                    const fallbackModels = await vscode.lm.selectChatModels({ vendor: 'copilot' });
                    model = fallbackModels[0];
                }

                if (!model) {
                    return { error: "No Copilot Language Model available in VS Code. Please start a conversation with Copilot first or check your subscription." };
                }

                // Convert messages
                const messages = params.messages.map((m: any) => {
                    if (m.role === 'assistant') return vscode.LanguageModelChatMessage.Assistant(m.content);
                    // Prepend System instructions to user message as SDK might not have 'System' factory yet or strictly typed
                    if (m.role === 'system') return vscode.LanguageModelChatMessage.User(`[SYSTEM INSTRUCTION]: ${m.content}`);
                    return vscode.LanguageModelChatMessage.User(m.content); 
                });

                // sendRequest(messages, options, token)
                const response = await model.sendRequest(messages, {}, new vscode.CancellationTokenSource().token);
                
                let fullText = '';
                for await (const fragment of response.text) {
                    fullText += fragment;
                }
                
                return { content: fullText };

            } catch (e: any) {
                return { error: e.message || "Unknown Error in Client AI Request" };
            }
        });
    });
}

export function deactivate(): Thenable<void> | undefined {
	if (!client) {
		return undefined;
	}
	return client.stop();
}
