import {
	createConnection,
	TextDocuments,
	Diagnostic,
	DiagnosticSeverity,
	ProposedFeatures,
	InitializeParams,
	DidChangeConfigurationNotification,
	TextDocumentSyncKind,
	InitializeResult,
    CodeAction,
    CodeActionKind,
    CodeActionParams,
    TextEdit,
    WorkspaceEdit
} from 'vscode-languageserver/node';

import {
	TextDocument
} from 'vscode-languageserver-textdocument';

import { RuleParser } from './ruleParser';
import { LLMService } from './llmService';

// Create a connection for the server, using Node's IPC as a transport.
// Also include all preview / proposed LSP features.
const connection = createConnection(ProposedFeatures.all);

// Create a simple text document manager.
const documents: TextDocuments<TextDocument> = new TextDocuments(TextDocument);

// Services
const ruleParser = new RuleParser();
const llmService = new LLMService(connection);

// State
const documentViolations: Map<string, any[]> = new Map(); // Keep track of violations for Fix All

let hasConfigurationCapability = false;
let hasWorkspaceFolderCapability = false;
let hasDiagnosticRelatedInformationCapability = false;

connection.onInitialize((params: InitializeParams) => {
	const capabilities = params.capabilities;

	// Does the client support the `workspace/configuration` request?
	// If not, we fall back using global settings.
	hasConfigurationCapability = !!(
		capabilities.workspace && !!capabilities.workspace.configuration
	);
	hasWorkspaceFolderCapability = !!(
		capabilities.workspace && !!capabilities.workspace.workspaceFolders
	);
	hasDiagnosticRelatedInformationCapability = !!(
		capabilities.textDocument &&
		capabilities.textDocument.publishDiagnostics &&
		capabilities.textDocument.publishDiagnostics.relatedInformation
	);

	const result: InitializeResult = {
		capabilities: {
			textDocumentSync: TextDocumentSyncKind.Full,
            codeActionProvider: {
                resolveProvider: true
            }
		}
	};
	if (hasWorkspaceFolderCapability) {
		result.capabilities.workspace = {
			workspaceFolders: {
				supported: true
			}
		};
	}
	return result;
});

connection.onInitialized(() => {
	if (hasConfigurationCapability) {
		// Register for all configuration changes.
		connection.client.register(DidChangeConfigurationNotification.type, undefined);
	}
	if (hasWorkspaceFolderCapability) {
		connection.workspace.onDidChangeWorkspaceFolders(_event => {
			connection.console.log('Workspace folder change event received.');
		});
	}
});

// The example settings
interface SemanticaSettings {
	maxNumberOfProblems: number;
	rules: string[];
}

const defaultSettings: SemanticaSettings = { maxNumberOfProblems: 1000, rules: [] };
let globalSettings: SemanticaSettings = defaultSettings;

// Cache the settings of all open documents
const documentSettings: Map<string, Thenable<SemanticaSettings>> = new Map();

connection.onDidChangeConfiguration(change => {
	if (hasConfigurationCapability) {
		// Reset all cached document settings
		documentSettings.clear();
	} else {
		globalSettings = <SemanticaSettings>(
			(change.settings.semantica || defaultSettings)
		);
	}

	// Revalidate all open text documents
	documents.all().forEach(validateTextDocument);
});

function getDocumentSettings(resource: string): Thenable<SemanticaSettings> {
	if (!hasConfigurationCapability) {
		return Promise.resolve(globalSettings);
	}
	let result = documentSettings.get(resource);
	if (!result) {
		result = connection.workspace.getConfiguration({
			scopeUri: resource,
			section: 'semantica'
		});
		documentSettings.set(resource, result);
	}
	return result;
}

// Only keep settings for open documents
documents.onDidClose(e => {
	documentSettings.delete(e.document.uri);
    documentViolations.delete(e.document.uri);
});

// The content of a text document has changed. This event is emitted
// when the text document first opened or when its content has changed.
documents.onDidChangeContent(change => {
	validateTextDocument(change.document);
});

async function validateTextDocument(textDocument: TextDocument): Promise<void> {
    connection.console.log(`[Validation] Starting validation for ${textDocument.uri}`);

	// In this simple example we get the settings for every validate run.
	const settings = await getDocumentSettings(textDocument.uri);
	const settingRules = settings.rules || [];

    // Get Rules from file (legacy/override support)
    const fileRules = await ruleParser.getRules(textDocument.uri);
	
	// Merge rules: Settings rules + File rules (deduplicated purely by string match? or just concat)
	// Let's just concat for now.
	const rules = Array.from(new Set([...settingRules, ...fileRules]));

    connection.console.log(`[Validation] Found ${rules.length} effective rules.`);
    
    // If no rules, clear diagnostics
    if (rules.length === 0) {
        connection.console.log(`[Validation] No rules found. Clearing diagnostics.`);
        connection.sendDiagnostics({ uri: textDocument.uri, diagnostics: [] });
        return;
    }

    // Validate
    const violations = await llmService.validate(textDocument.getText(), rules);
    documentViolations.set(textDocument.uri, violations); // Cache violations
    connection.console.log(`[Validation] Found ${violations.length} violations.`);

	const diagnostics: Diagnostic[] = [];

    for (const v of violations) {
        if (diagnostics.length >= settings.maxNumberOfProblems) break;

        const line = Math.max(0, v.lineNumber);
        const diagnostic: Diagnostic = {
			severity: DiagnosticSeverity.Warning,
			range: {
				start: { line: line, character: 0 },
				end: { line: line, character: Number.MAX_VALUE } // Highlight full line
			},
			message: `${v.message}`,
			source: 'Semantica'
		};
        diagnostics.push(diagnostic);
    }

	// Send the computed diagnostics to VS Code.
	connection.sendDiagnostics({ uri: textDocument.uri, diagnostics });
}

connection.onDidChangeWatchedFiles(_change => {
	// Monitored files have change in VS Code
    ruleParser.clearCache();
    documents.all().forEach(validateTextDocument);
});

// Make the text document manager listen on the connection
// for open, change and close text document events
documents.listen(connection);

// Listen on the connection
connection.listen();

connection.onCodeAction(async (params: CodeActionParams): Promise<CodeAction[]> => {
    const textDocument = documents.get(params.textDocument.uri);
    if (!textDocument) return [];

    const actions: CodeAction[] = [];

    // 1. Identify Sentinel Diagnostics
    const sentinelDiagnostics = params.context.diagnostics.filter(d => d.source === 'Semantica');
    
    // 2. Add individual fixes (lazy resolved)
    for (const diagnostic of sentinelDiagnostics) {
        const action: CodeAction = {
            title: `Semantica Fix: ${diagnostic.message}`,
            kind: CodeActionKind.QuickFix,
            diagnostics: [diagnostic],
            data: {
                type: 'fixOne',
                uri: textDocument.uri,
                range: diagnostic.range,
                message: diagnostic.message
            }
        };
        actions.push(action);
    }

    // 3. Add "Fix All" if there are any violations in the file
    const fileViolations = documentViolations.get(textDocument.uri) || [];
    if (fileViolations.length > 0) {
        // Source Action (for "Source Action..." menu and on-save)
        const fixAllSourceAction: CodeAction = {
            title: "Fix all Semantica issues in file",
            kind: CodeActionKind.SourceFixAll,
            data: {
                type: 'fixAll',
                uri: textDocument.uri
            }
        };
        actions.push(fixAllSourceAction);

        // Quick Fix (for Lightbulb menu)
        const fixAllQuickFix: CodeAction = {
            title: "✨ Fix ALL Semantica Issues",
            kind: CodeActionKind.QuickFix,
            isPreferred: true, // Promotes it to the top/blue bulb
            data: {
                type: 'fixAll',
                uri: textDocument.uri
            }
        };
        actions.push(fixAllQuickFix);
    }

    return actions;
});

connection.onCodeActionResolve(async (action: CodeAction): Promise<CodeAction> => {
    const data = action.data;
    if (!data || !data.uri) return action;

    const textDocument = documents.get(data.uri);
    if (!textDocument) return action;

    // Retrieve settings/rules
    const settings = await getDocumentSettings(data.uri);
    const settingRules = settings.rules || [];
    const fileRules = await ruleParser.getRules(data.uri);
	const rules = Array.from(new Set([...settingRules, ...fileRules]));

    if (data.type === 'fixOne') {
        const lineText = textDocument.getText(data.range);
        const fix = await llmService.generateFix(lineText, data.message, rules);
        if (fix) {
            action.edit = {
                changes: {
                    [data.uri]: [ TextEdit.replace(data.range, fix.newText) ]
                }
            };
            // Update title to be specific
            action.title = `Semantica: ${fix.title}`;
        }
    } else if (data.type === 'fixAll') {
        const violations = documentViolations.get(data.uri) || [];
        if (violations.length === 0) return action;

        const newCode = await llmService.fixAll(textDocument.getText(), violations, rules);
        if (newCode) {
            const fullRange = {
                start: { line: 0, character: 0 },
                end: textDocument.positionAt(textDocument.getText().length)
            };
            action.edit = {
                changes: {
                    [data.uri]: [ TextEdit.replace(fullRange, newCode) ]
                }
            };
        }
    }

    return action;
});
