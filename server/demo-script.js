const { RuleParser } = require('./out/src/ruleParser');
const { LLMService } = require('./out/src/llmService');
const path = require('path');
const fs = require('fs');

async function run() {
    console.log("--- Sentinel Demo ---");
    
    // 1. Setup Mock Workspace
    const demoDir = path.join(__dirname, 'demo-workspace');
    if (!fs.existsSync(demoDir)) fs.mkdirSync(demoDir);

    const sentinelFile = path.join(demoDir, '.sentinel');
    fs.writeFileSync(sentinelFile, "- Do not use 'var'. Use 'const'.\n- Avoid using 'console.log' in production code.");
    
    // Create a normalized file URI properly
    // Windows paths in URIs can be tricky. file:///c:/...
    const normalizedPath = demoDir.replace(/\\/g, '/');
    const codeFileUri = `file:///${normalizedPath}/test.ts`;
    
    // 2. Test Rule Parsing
    console.log(`[1] Reading Rules from: ${sentinelFile}`);
    const ruleParser = new RuleParser();
    
    // Mock the cache or something? No, it should read from disk.
    // The RuleParser uses URI parsing.
    
    const rules = await ruleParser.getRules(codeFileUri);
    console.log("Found Rules:", rules);

    // 3. Test Validation
    const code = `
    function test() {
        var x = 10;
        console.log(x);
    }
    `;
    console.log("\n[2] Validating Code:");
    console.log(code);
    
    const llmService = new LLMService();
    // Using Mock (no API key)
    const violations = await llmService.validate(code, rules, "");
    
    console.log("\n[3] Violations Found:");
    console.log(JSON.stringify(violations, null, 2));
    
    // Cleanup
    // fs.rmSync(demoDir, { recursive: true, force: true });
}

run();
