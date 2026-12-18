# Consultai — Serviço de Agendamentos

Integra o Consultai ao sistema de agendamentos da clínica (hoje, o **Simples Dental**): busca consultas e telefone do paciente, e confirma, cancela ou marca pedido de reagendamento.

**Stack:** Node.js 22 · TypeScript (ESM) · Fastify · Zod · Pino

> A API do Simples Dental usada aqui é a mesma que o sistema web usa; não é uma API pública documentada.
> Ela pode mudar sem aviso. Por isso, todo o acesso fica isolado em `src/providers/simples-dental/`.

## Rodando

```bash
cd back/scheduling-service
nvm use
npm install
cp .env.example .env   # preencha usuário/senha do Simples Dental e troque a API_KEY
npm run dev            # porta 3334
```

Se o usuário tiver acesso a mais de uma clínica, consulte `GET /simples-dental/companies` e preencha `SIMPLES_DENTAL_COMPANY_ID`.

## Rotas

Todas (exceto `/health`) exigem o header `x-api-key`.

| Método | Rota                                   | Status        | Descrição                                       |
|--------|----------------------------------------|---------------|-------------------------------------------------|
| GET    | `/simples-dental/companies`            | ✅ pronto      | Faz login e lista as clínicas da conta (sem tokens) |
| GET    | `/simples-dental/session`              | ✅ pronto      | Clínica e profissional da sessão atual          |
| GET    | `/appointments?from=…&to=…`            | ✅ pronto (sem telefone) | Consultas no período (datas ISO com fuso), ordenadas por horário |
| GET    | `/appointments/:id`                    | ✅ pronto      | Detalhe da consulta, com celular do paciente (`5535…`) e `confirmationAllowed` |
| POST   | `/appointments/:id/confirm`            | ✅ pronto      | Marca como confirmada                          |
| POST   | `/appointments/:id/cancel`             | ✅ pronto      | Cancela (o `reason` ainda não é enviado ao Simples Dental) |
| GET    | `/appointments/:id/available-slots?after=…&limit=3` | ✅ pronto | Horários livres para remarcar (ver abaixo)  |
| POST   | `/appointments/:id/reschedule`         | ✅ pronto      | `{ "start": "<ISO>" }` → remarca (409 se o horário não estiver mais livre) |

Rotas ainda não implementadas respondem `501`. Erros do Simples Dental respondem `502`.

## Login no Simples Dental

- `POST /loginmultiplo` com `{ username, password, fingerprint }`.
- `fingerprint` é `base64("<user-agent>+<resolução>+<idioma>+<fuso>")`, gerado pelo serviço.
- A resposta traz um token geral e, para cada clínica, o profissional e um `user.token`. O serviço usa a clínica de `SIMPLES_DENTAL_COMPANY_ID`.
- As chamadas seguintes enviam `x-auth-token: <user.token da clínica>` e `x-canary: false`.
- Se uma chamada responder `401`, o serviço refaz o login e tenta de novo uma vez.

## Remarcação

`available-slots` devolve **um horário por dia útil**, o mais próximo do horário original da consulta
(quem marcou às 14h provavelmente prefere a tarde). Regras:

- segunda a sexta, dentro de `WORK_HOURS` (padrão `08:00-12:00,13:00-18:00`), em passos de `SLOT_STEP_MINUTES`;
- sem feriados: nacionais, Carnaval, Sexta-feira Santa, Corpus Christi e os de `EXTRA_HOLIDAYS` (ex.: municipais);
- sem conflito com consultas não canceladas e compromissos (`disponivelAtendimento: false`; `diaInteiro` bloqueia o dia) do mesmo profissional;
- com a mesma duração da consulta, a partir do dia seguinte, até `RESCHEDULE_SEARCH_DAYS` dias.

Para "ver mais", passe em `after` o início da última opção recebida.
`reschedule` confere tudo de novo antes de gravar e responde `409` se o horário foi ocupado nesse meio tempo.
A consulta remarcada fica **confirmada** (`status: 1`), já que o próprio paciente escolheu o horário.

## Endpoints do Simples Dental em uso

| Operação          | Chamada                                                                                     |
|-------------------|---------------------------------------------------------------------------------------------|
| Login             | `POST /loginmultiplo`                                                                       |
| Listar consultas  | `GET /consultas?minimal=true&startDh=<ISO UTC>&endDh=<ISO UTC>&idsProfissional=<id,…>`        |
| Detalhe           | `GET /consultas/:id`                                                                        |
| Confirmar         | `PUT /consultas/:id` com `{ "status": 1 }`                                                  |
| Cancelar          | `PUT /consultas/:id` com `{ "status": 6 }`                                                  |
| Compromissos      | `GET /compromissos?minimal=true&startDh=…&endDh=…&idsProfissional=…` (horários bloqueados)   |
| Remarcar          | `PUT /consultas/:id` com a consulta completa (de `GET /consultas/:id`, sem `@id`, profissional/cadeira só com id), nova `data` e `status: 1` |

Na listagem, `data` é o início (UTC), `tempoEstimado` a duração em minutos e `status` um código numérico
(`0` = agendada, `1` = confirmada, `2` = em atendimento, `3` = finalizada, `4` = paciente aguardando, `5` = cancelada pelo profissional, `6` = cancelada pelo paciente, `7` = falta). Ela **não traz telefone nem id do paciente**.

No detalhe:
- **Celular:** `paciente.celular` + `paciente.ddi` → `5535997…` (formato aceito pelo whatsapp-service).
- **`confirmationAllowed`:** `false` se o paciente (`paciente.enviarConfirmacaoConsulta`) ou a consulta
  (`enviarMensagemConfirmacao` / `enviarConfirmacao`) estiverem marcados para não receber confirmação.
  Só informativo: o envio do Consultai **ignora** essa marcação e envia para todas as consultas agendadas.
- **Excluída:** consulta com `excluido: true` vem com status `cancelled`.

Por padrão é lida a agenda do profissional do usuário logado; para outros, use `SIMPLES_DENTAL_PROFESSIONAL_IDS`.

## Pendências

Para cada item, capture no navegador (DevTools > Network > Fetch/XHR) o método, a URL, os headers, o corpo e a resposta:

1. ~~Header de autenticação~~ ✅ `x-auth-token: <token>` + `x-canary: false`
2. ~~Abrir a agenda de um dia~~ ✅
3. ~~Celular do paciente~~ ✅ (via `GET /consultas/:id`)
4. ~~Confirmar uma consulta~~ ✅ (`status: 1`)
5. ~~Cancelar uma consulta~~ ✅ (`status: 6`)
6. ~~Remarcar~~ ✅
7. **Horário de atendimento por profissional:** hoje é um só (`WORK_HOURS`) para todos os dias úteis. Se o Simples Dental tiver a grade de horários do profissional, dá para ler de lá.
8. **Conflito de sala:** só são considerados os horários do profissional; outro profissional usando a mesma sala no horário não é verificado.

## Estrutura

```
src/
├── index.ts
├── config.ts
├── http/server.ts
└── providers/
    ├── types.ts                        # interface SchedulingProvider (independe do sistema)
    └── simples-dental/
        ├── client.ts                   # login, sessão, chamadas autenticadas
        └── simples-dental.provider.ts  # consultas, compromissos, confirmar/cancelar/remarcar
└── availability/
    ├── availability.service.ts         # horários livres e remarcação
    ├── holidays.ts                     # feriados (nacionais + móveis + extras)
    └── time.ts                         # datas no fuso da clínica
```

## Painel: configurações e logs

Usadas pelo `api-gateway` (painel). Também exigem `x-api-key`.

| Método | Rota        | Descrição                                                                     |
|--------|-------------|-------------------------------------------------------------------------------|
| GET    | `/settings` | Configurações atuais e os padrões                                             |
| PUT    | `/settings` | Valida, grava em `data/settings.json` e aplica na hora (sem reiniciar)        |
| GET    | `/logs`     | Últimos registros em memória (até 2.000), mais recentes primeiro. `?minLevel=&after=&limit=` |

As configurações do arquivo têm prioridade sobre as variáveis do `.env`, que passam a ser só os valores padrão.
Senhas, tokens e chaves são omitidos dos logs.

## Lote de confirmações

`GET /confirmations/batch?runDate=AAAA-MM-DD&professionalIds=123456` — consultas do próximo dia útil depois de `runDate`
(padrão: hoje), com celular e, para as que não devem receber, o motivo (`Já confirmada`, `Cancelada`,
`Paciente sem celular cadastrado`…). Usado pelo envio automático do whatsapp-service.

## Profissionais

A agenda lida no Simples Dental (filtro `idsProfissional`) vem de `professionals` nas configurações
(painel → Configurações → Profissionais): `[{ id, name, active, autoConfirmation, rescheduling, pix }]`.
  - `autoConfirmation`: `{ enabled, time }` — envio automático das confirmações desta profissional.
  - `rescheduling`: `{ slotStepMinutes, searchDays }` — intervalo entre os horários oferecidos e quantos dias à frente
    procurar, ao remarcar consultas desta profissional. Profissionais sem esse campo herdam o `slotStepMinutes` /
    `searchDays` gerais, que também valem para consultas de profissionais não cadastradas.
  - `pix`: `{ keyType, key, receiverName, city }` ou `null` — chave Pix de recebimento. `keyType` é `cpf`, `cnpj`,
    `email`, `phone` ou `random`; a chave é validada (dígitos do CPF/CNPJ, formato do celular/UUID) e salva
    normalizada (`+55DDDNÚMERO` para celular). `receiverName` até 25 e `city` até 15 caracteres (limites do BR Code).

- Só as **ativas** entram na busca (envio de confirmações).
- Nenhuma ativa = nenhuma consulta é buscada.
- Lista vazia = agenda da profissional do usuário que faz login. `SIMPLES_DENTAL_PROFESSIONAL_IDS` no `.env` só
  preenche a lista inicial, enquanto não há `data/settings.json`.

## Agenda

`GET /calendar?from=ISO&to=ISO&professionalId=123` — consultas da profissional no período (inclusive canceladas:
`id`, `patientName`, `start`, `end`, `status`, `sourceStatus`, `room`) e bloqueios da agenda (`blocks`: compromissos
com `disponivelAtendimento: false`). Período máximo de 62 dias. Usado pela tela Agenda do painel.
