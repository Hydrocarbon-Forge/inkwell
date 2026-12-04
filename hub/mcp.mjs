// Streamable-HTTP MCP server (stateless): lets any agent read and write AFFiNE docs.
import { completeOp, findDoc, listDocs, queueOp, readDoc } from './docs.mjs';
import { listProjects } from './projects.mjs';

const text = value => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
});

const string = description => ({ type: 'string', description });
const object = (properties, required = []) => ({ type: 'object', properties, required });

const summary = doc => ({
  docId: doc.docId,
  title: doc.title,
  tags: doc.tags,
  updatedAt: doc.updatedAt,
  file: doc.path,
});

const TOOLS = [
  {
    name: 'list_documents',
    description: 'List or search the AFFiNE documents (title and full text).',
    inputSchema: object({ query: string('Optional search text') }),
    run: ({ query }) => listDocs(query).map(summary),
  },
  {
    name: 'read_document',
    description: 'Read one AFFiNE document as Markdown.',
    inputSchema: object({ docId: string('Document id') }, ['docId']),
    run: ({ docId }) => {
      const doc = readDoc(docId);
      if (!doc) throw new Error(`No document with id ${docId}`);
      return doc.markdown;
    },
  },
  {
    name: 'create_document',
    description: 'Create a new AFFiNE document from Markdown. AFFiNE must be open.',
    inputSchema: object({ title: string('Title'), markdown: string('Body as Markdown') }, ['title', 'markdown']),
    run: ({ title, markdown }) => queueOp({ type: 'create', title, markdown }),
  },
  {
    name: 'append_to_document',
    description: 'Append Markdown to the end of an AFFiNE document. AFFiNE must be open.',
    inputSchema: object({ docId: string('Document id'), markdown: string('Markdown to add') }, ['docId', 'markdown']),
    run: ({ docId, markdown }) => {
      const doc = findDoc(docId);
      if (!doc) throw new Error(`No document with id ${docId}`);
      return queueOp({ type: 'append', docId, workspaceId: doc.workspaceId, markdown });
    },
  },
  {
    name: 'list_code_projects',
    description: 'List the code projects (name and folder) added in the Code tab.',
    inputSchema: object({}),
    run: () => listProjects(),
  },
];

export { completeOp };

export async function handleMcp(message) {
  const { id, method, params } = message ?? {};
  if (id === undefined) return null; // notification
  const reply = result => ({ jsonrpc: '2.0', id, result });
  const fail = (code, msg) => ({ jsonrpc: '2.0', id, error: { code, message: msg } });
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'inkwell', version: '0.1.0' },
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS.map(({ run, ...tool }) => tool) });
    case 'tools/call': {
      const tool = TOOLS.find(t => t.name === params?.name);
      if (!tool) return fail(-32602, `Unknown tool ${params?.name}`);
      try {
        return reply(text(await tool.run(params.arguments ?? {})));
      } catch (error) {
        return reply({ ...text(error.message), isError: true });
      }
    }
    default:
      return fail(-32601, 'Method not found');
  }
}
