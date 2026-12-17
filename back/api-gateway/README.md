# Consultai — API Gateway

Porta de entrada do painel (front-end). Faz o login do painel e repassa as chamadas aos serviços internos.
As chaves dos serviços (`API_KEY`) ficam só aqui, no servidor — nunca chegam ao navegador.

**Stack:** Node.js 22 · TypeScript (ESM) · Fastify · Zod · Pino

## Rodando

```bash
cd back/api-gateway
nvm use
npm install
cp .env.example .env          # já vem com SESSION_SECRET e chaves se você usou o .env gerado
npm run hash-password         # digite a senha do painel; copie a linha ADMIN_PASSWORD_HASH=… para o .env
npm run dev                   # porta 3000
```

## Segurança

- **Login:** um usuário administrador (`ADMIN_USERNAME` + `ADMIN_PASSWORD_HASH`, scrypt). A senha nunca fica em texto no `.env`.
- **Sessão:** cookie `HttpOnly`, `SameSite=Strict`, assinado com HMAC (`SESSION_SECRET`), válido por `SESSION_HOURS`.
  Em produção com HTTPS, use `COOKIE_SECURE=true`.
- **CSRF:** toda chamada que altera algo exige o header `x-consultai: 1` (o front envia).
- **Força bruta:** 5 senhas erradas bloqueiam o IP por 15 minutos.

## Rotas

| Método | Rota                           | Descrição                                               |
|--------|--------------------------------|---------------------------------------------------------|
| POST   | `/api/auth/login`              | `{ username, password }` → cria a sessão                |
| POST   | `/api/auth/logout`             | Encerra a sessão                                        |
| GET    | `/api/auth/me`                 | Usuário logado                                          |
| GET    | `/api/services`                | Situação dos serviços (`whatsapp`, `scheduling`)        |
| GET    | `/api/whatsapp/status`         | Status da conexão e QR code                             |
| POST   | `/api/whatsapp/logout`         | Desconecta o número                                     |
| GET    | `/api/confirmations`           | Envio automático: próximo envio e último relatório      |
| POST   | `/api/confirmations/run`       | Envia agora (`{ dryRun: true }` = prévia)               |
| GET    | `/api/scheduling/session`      | Testa o login no Simples Dental                         |
| GET/PUT| `/api/settings/whatsapp`       | Textos das mensagens, nome da clínica, intervalo de envio |
| GET/PUT| `/api/settings/scheduling`     | Horário de atendimento, remarcação, feriados            |
| GET    | `/api/logs?service=&minLevel=&limit=` | Logs dos três serviços, mais recentes primeiro    |
