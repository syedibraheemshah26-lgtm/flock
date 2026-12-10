// A tiny fake OpenAI-compatible server, for testing the agent loop with no key.
// Run: node scripts/mock-openai.mjs 4599
import http from 'node:http';

const port = Number(process.argv[2] || 4599);
let turn = 0;

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const payload = JSON.parse(body || '{}');
    const messages = payload.messages || [];
    const last = messages[messages.length - 1] || {};
    const hadTool = messages.some((m) => m.role === 'tool');
    turn += 1;

    let message;
    if (!hadTool) {
      message = {
        role: 'assistant',
        content: 'I will write the file.',
        tool_calls: [
          {
            id: `call_${turn}`,
            type: 'function',
            function: { name: 'write_file', arguments: JSON.stringify({ path: 'mock-agent.txt', content: 'hello from the mock model\nsecond line\n' }) },
          },
        ],
      };
    } else if (messages.filter((m) => m.role === 'tool').length === 1) {
      message = {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: `call_${turn}`, type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'ls -1' }) } },
        ],
      };
    } else {
      message = { role: 'assistant', content: `Done. The last tool said: ${String(last.content || '').split('\n')[0]}` };
    }

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'mock', object: 'chat.completion', choices: [{ index: 0, message, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 12 } }));
  });
});

server.listen(port, '127.0.0.1', () => console.log(`mock openai on ${port}`));
