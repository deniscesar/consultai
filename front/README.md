# Consultai — Painel (front-end)

Painel de gestão: conexão do WhatsApp, configurações e logs de depuração.

**Stack:** React 19 · Vite · TypeScript · React Router · TanStack Query

## Rodando

Precisa do `api-gateway` (porta 3000) e dos serviços rodando. Em desenvolvimento, o Vite repassa `/api` ao gateway.

```bash
cd front
nvm use 22        # o Vite exige Node 20+
npm install
npm run dev       # http://localhost:5173
```

## Telas

| Tela            | O que faz                                                                                   |
|-----------------|---------------------------------------------------------------------------------------------|
| Login           | Usuário e senha do painel (definidos no `.env` do api-gateway)                              |
| Agenda (início) | Calendário da profissional (semana ou mês) com as consultas do Simples Dental por situação e os bloqueios da agenda. Abre na primeira profissional em ordem alfabética |
| Confirmações    | Próximo envio automático (seg–sex, para o próximo dia útil), prévia, "Enviar agora" e o relatório do último envio |
| WhatsApp        | Status da conexão, QR code para conectar, desconectar o número, testar conexão com o Simples Dental |
| Configurações   | **Atendimento:** faixas de horário, intervalo entre horários, dias de busca, feriados locais. **Mensagens:** envio automático (liga/desliga, horário), nome da clínica, intervalo entre envios, todos os textos, com prévia estilo WhatsApp |
| Logs            | Registros dos três serviços com filtro por serviço, nível e busca; clique na linha para ver os detalhes |

As configurações são gravadas em `data/settings.json` de cada serviço e valem na hora.
