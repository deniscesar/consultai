# Consultai — Serviço de WhatsApp

Serviço de envio e recebimento de mensagens do WhatsApp do Consultai, usando [Baileys](https://baileys.wiki/).

**Stack:** Node.js 22 · TypeScript (ESM) · Fastify · Baileys 7 · SQLite (sessão do WhatsApp) · Zod · Pino

## Rodando

```bash
cd back/whatsapp-service
nvm use            # usa o Node 22 do .nvmrc (o Baileys exige Node >= 20)
npm install
cp .env.example .env   # e troque a API_KEY
npm run dev
```

Na primeira execução aparece um QR code no terminal. No celular da clínica: **WhatsApp > Aparelhos conectados > Conectar aparelho**.
A sessão fica salva em `data/whatsapp-session.db` (trate como uma senha; não vai para o git).

## Rotas

Todas (exceto `/health`) exigem o header `x-api-key`.

| Método | Rota                  | Descrição                                                        |
|--------|-----------------------|------------------------------------------------------------------|
| GET    | `/health`             | Verifica se a API está no ar                                     |
| GET    | `/whatsapp/status`    | `status`, telefone conectado e `qr` (PNG em data URL) se aguardando leitura |
| POST   | `/whatsapp/check`     | `{ "phone" }` → informa se o número tem WhatsApp                 |
| POST   | `/whatsapp/messages`  | `{ "phone", "text" }` → envia texto (201 com `id` e `jid`)       |
| POST   | `/whatsapp/templates/appointment-confirmation` | Pedido de confirmação de consulta com botões (ver abaixo) |
| POST   | `/whatsapp/logout`    | Desconecta o número e gera um novo QR code                      |

`phone` aceita formatos como `(11) 98765-4321` ou `+55 11 98765-4321`. Sem DDI, assume Brasil (55).

Exemplo:

```bash
curl -X POST localhost:3333/whatsapp/messages \
  -H "x-api-key: $API_KEY" -H 'content-type: application/json' \
  -d '{"phone":"11987654321","text":"Olá! Confirmamos sua consulta amanhã às 14h?"}'
```

Erros: `400` dados inválidos, `401` sem chave, `422` número sem WhatsApp, `503` WhatsApp desconectado.

## Confirmação de consulta

Envia texto com data/hora e três botões: **✅ Confirmar**, **🔄 Reagendar**, **❌ Cancelar** (reply buttons do Baileys).

```bash
curl -X POST localhost:3333/whatsapp/templates/appointment-confirmation \
  -H "x-api-key: $API_KEY" -H 'content-type: application/json' \
  -d '{
    "appointmentId": "abc123",
    "phone": "(35) 99999-0000",
    "patientName": "Maria da Silva",
    "dateTime": "2026-12-18T14:30:00-03:00",
    "professional": "Dra. Ana Souza",
    "clinicName": "Clínica Bem Estar"
  }'
```

`professional` e `clinicName` são opcionais. `dateTime` precisa do fuso (`-03:00` ou `Z`); a data é exibida no fuso `TIMEZONE`.

**Respostas do paciente** (com o `scheduling-service` configurado em `SCHEDULING_SERVICE_URL`):

| Paciente                    | O que acontece                                                                            |
|-----------------------------|-------------------------------------------------------------------------------------------|
| ✅ Confirmar                 | Consulta confirmada no Simples Dental + mensagem de agradecimento                         |
| ❌ Cancelar                  | Consulta cancelada (pelo paciente) + mensagem                                             |
| 🔄 Reagendar                 | Recebe 3 horários livres como botões (um por dia útil)                                    |
| Responde "outros"           | Recebe os próximos horários                                                               |
| Escolhe um horário          | Consulta remarcada (e confirmada) + mensagem com a nova data. Se o horário acabou de ser ocupado, recebe novas opções |

- Cada botão leva o id da consulta (`appt:confirm:<id>`, `slot:<id>:<início>`), então a resposta sempre vai para a consulta certa.
- Respostas digitadas ("confirmo", "quero remarcar", "cancelar", 1/2/3) valem para a última confirmação enviada ao número. Respostas com "não" são ignoradas, para a recepção tratar.
- Se o `scheduling-service` falhar, o paciente recebe um aviso de que a equipe vai entrar em contato, e o erro fica no log.
- Sem `SCHEDULING_SERVICE_URL`, as respostas só são registradas (eventos `reply`/`rescheduled` em `src/index.ts`).

Textos e botões: `src/templates/appointment-confirmation.ts`. Fluxo da conversa: `src/appointments/appointment-flow.service.ts`.

## Comportamento

- **Fila de envio:** mensagens saem uma por vez, com intervalo mínimo de `WA_SEND_INTERVAL_MS` (padrão 3s). A fila fica em memória: se o processo reiniciar, os envios pendentes se perdem.
- **Estado das conversas** (confirmações pendentes e remarcações em andamento) fica em memória até existir o banco de dados: se o serviço reiniciar, botões já enviados continuam funcionando, mas respostas digitadas e "outros" deixam de ser reconhecidos.
- **Reconexão:** quedas de rede reconectam sozinhas (com espera crescente até 60s). Se o aparelho for desconectado no celular, a sessão é apagada e um novo QR é gerado. Se a sessão for aberta em outro servidor (erro 440), o serviço para e espera ação manual.
- **Mensagens recebidas:** o serviço emite o evento `message` (`src/index.ts`), ainda sem tratamento. É aqui que entra a lógica de confirmar/cancelar consulta.

## Estrutura

```
src/
├── index.ts                     # inicialização
├── config.ts                    # variáveis de ambiente (validadas)
├── http/server.ts               # rotas Fastify
└── whatsapp/
    ├── whatsapp.service.ts      # conexão, QR, reconexão, envio, recebimento
    └── phone.ts                 # normalização de telefone
├── templates/
│   └── appointment-confirmation.ts  # textos, botões e leitura das respostas
├── appointments/
│   └── appointment-flow.service.ts  # conversa: confirmar, cancelar, oferecer horários, remarcar
└── scheduling/
    └── scheduling.client.ts         # chamadas ao scheduling-service
```

## Cuidados com o número

O Baileys não é oficial. O WhatsApp pode bloquear o número em caso de envio em massa ou denúncias.
Use um número dedicado, aqueça o número aos poucos e envie apenas para pacientes da clínica.

## Painel: configurações e logs

Usadas pelo `api-gateway` (painel). Também exigem `x-api-key`.

| Método | Rota        | Descrição                                                                     |
|--------|-------------|-------------------------------------------------------------------------------|
| GET    | `/settings` | Configurações atuais e os padrões                                             |
| PUT    | `/settings` | Valida, grava em `data/settings.json` e aplica na hora (sem reiniciar)        |
| GET    | `/logs`     | Últimos registros em memória (até 2.000), mais recentes primeiro. `?minLevel=&after=&limit=` |

As configurações do arquivo têm prioridade sobre as variáveis do `.env`, que passam a ser só os valores padrão.
Senhas, tokens e chaves são omitidos dos logs.

## Cobrança (disparo manual)

Painel → **Cobrança**: escolhe a **profissional que cobra** e digita, para cada paciente, **nome, celular, valor e
vencimento**. Não há busca automática nem envio automático.

- A mensagem (painel → Configurações → Mensagens do WhatsApp → Cobrança) vai com o botão **Copiar chave Pix**
  (`cta_copy`) da profissional. A chave também vai no rodapé, para aparecer onde o botão não aparece.
  Variáveis: `{nome}`, `{valor}`, `{vencimento}`, `{dias}` (dias de atraso), `{clinica}`, `{profissional}`, `{recebedor}`.
- Só profissionais com chave Pix cadastrada (Configurações → Profissionais) podem cobrar.
- As mensagens vão pela **fila em massa** (mesmo intervalo das confirmações, mín. 60 s entre envios).
- Cada envio fica no histórico em `data/billing.json` (nome, final do celular, valor, vencimento, profissional).

| Método | Rota              | Descrição                                                                                   |
|--------|-------------------|---------------------------------------------------------------------------------------------|
| GET    | `/billing/status` | Andamento do envio, histórico de cobranças e último relatório                               |
| POST   | `/billing/run`    | `{ professionalId, items: [{ name, phone, amount, dueDate }], dryRun? }` — envia em 2º plano |

## Envio automático das confirmações

Configurado **por profissional** (painel → Configurações → Profissionais: ligado/desligado e horário;
fica nas configurações do scheduling-service). De **segunda a sexta**, no horário de cada profissional (fuso
`TIMEZONE`), o serviço envia a confirmação das consultas do **próximo dia útil** dela: segunda → terça, …,
**sexta → segunda** (feriados são pulados).

- O agendador confere a cada 30 s (e relê a configuração); profissionais com o mesmo horário saem num só envio.
- Só profissionais **ativas** e com o envio ligado; só consultas **status 0 (Agendada)** com celular.
- **Sem duplicatas:** cada envio fica em `data/confirmations.json` (consulta + horário).
- **Serviço fora do ar no horário:** ao subir no mesmo dia (até 6 h depois), faz o envio atrasado.
- **Ligado (ou horário alterado) depois do horário de hoje:** começa no próximo dia útil — não dispara na hora.
- **Falhas** (WhatsApp desconectado, Simples Dental fora): até 3 tentativas por dia, 10 min entre elas. Depois,
  use "Enviar agora" no painel.

| Método | Rota                    | Descrição                                                              |
|--------|-------------------------|------------------------------------------------------------------------|
| GET    | `/confirmations/status` | Por profissional: ligado, horário, próximo envio; e o último relatório |
| POST   | `/confirmations/run`    | Envia agora. `{ "dryRun": true }` só mostra o que seria enviado        |

## Fila de envio

- **Pedidos de confirmação** (envio em massa): no mínimo **60 s** entre um e outro (`sendIntervalSeconds`, 60–600,
  painel → Configurações → Mensagens do WhatsApp; padrão inicial vem de `WA_SEND_INTERVAL_MS`).
- **Respostas ao paciente** (confirmado, opções de horário, remarcado…): passam na frente, com 1,5 s de respiro.
- `POST /confirmations/run` sem `dryRun` responde **202** na hora e envia em segundo plano; o progresso fica em
  `GET /confirmations/status` (`progress`).
