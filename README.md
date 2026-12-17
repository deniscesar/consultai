# Consultai

Sistema de atendimento e confirmação de consultas de pacientes via WhatsApp.

## Estrutura

| Pasta    | Descrição                                                        |
|----------|------------------------------------------------------------------|
| `front/` | Painel de gestão: WhatsApp, configurações e logs                  |
| `back/`  | Serviços do back-end (ex.: `back/whatsapp-service/`)            |
| `docs/`  | Documentação do projeto (requisitos, arquitetura, decisões)      |

## Rodando tudo em desenvolvimento

Em 4 terminais (Node 22: `nvm use 22`):

```bash
cd back/whatsapp-service   && npm run dev   # 3333
cd back/scheduling-service && npm run dev   # 3334
cd back/api-gateway        && npm run dev   # 3000
cd front                   && npm run dev   # http://localhost:5173
```

Na primeira vez, defina a senha do painel: `cd back/api-gateway && npm run hash-password`.

## Produção (Docker / Portainer)

Todos os serviços sobem com o `docker-compose.yml` da raiz. Passo a passo em [`deploy/README.md`](deploy/README.md).
