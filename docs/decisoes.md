# Decisões técnicas

| Item          | Decisão                 | Status     |
|---------------|-------------------------|------------|
| Front-end     | React + Vite (TypeScript) | Definido   |
| Back-end      | Node.js 22 + TypeScript + Fastify, um serviço por pasta em `back/` | Definido |
| WhatsApp      | Baileys 7 direto no back (não oficial) | Definido |
| Banco de dados| PostgreSQL              | Definido   |
| Painel        | React + Vite, login via `api-gateway` (cookie HttpOnly) | Definido |
| Agendamentos  | Simples Dental, via API usada pelo sistema web (não documentada) | Em andamento |

## Observações
- **Baileys** conecta via WhatsApp Web, sem aprovação da Meta.
  Risco: o número pode ser bloqueado se houver envio em massa ou muitas denúncias.
  Recomenda-se usar um número dedicado, espaçar os envios e enviar só para pacientes
  que já têm relacionamento com a clínica.
- **Simples Dental** não tem API pública documentada. O `scheduling-service` usa as mesmas chamadas do
  sistema web, com login de um usuário da clínica. Elas podem mudar sem aviso; o acesso fica isolado em
  `back/scheduling-service/src/providers/simples-dental/` para facilitar ajustes ou trocar por API oficial.
