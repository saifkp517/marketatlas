# backend

NestJS 11 API for MarketAtlas: chat over the last 15 days of English news headlines, and the same
search over MCP for users' own agents.

- `src/agent/`: chat sessions, the agent, and the MCP endpoint with its keys
- `src/storage/`: the headline corpus (GDELT download, embeddings, search), with its own migrations
- `src/auth/`, `src/workspaces/`, `src/invites/`, `src/realtime/`, `src/waitlist/`, `src/mail/`

## Run

```bash
npm install
cp .env.example .env   # fill in
npm run db:migrate
npx drizzle-kit migrate --config src/storage/drizzle.config.ts
npm run start:dev      # or: npm run build && npm run start:prod
```

Listens on `PORT` (default 4000). `GET /health`; API docs at `/docs`.
