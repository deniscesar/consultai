# Consultai — Back-end

Cada serviço do back-end fica em sua própria pasta, com dependências e configuração independentes.

| Serviço                                  | Descrição                                                         |
|------------------------------------------|-------------------------------------------------------------------|
| [`whatsapp-service/`](whatsapp-service/) | Conexão com o WhatsApp (Baileys): QR code, envio e recebimento de mensagens |
| [`scheduling-service/`](scheduling-service/) | Integração com o sistema de agendamentos (Simples Dental): consultas, telefone do paciente, confirmar/cancelar/reagendar |
| [`api-gateway/`](api-gateway/) | Login do painel e acesso aos serviços (as chaves ficam só no servidor) |

## Portas

| Serviço             | Porta |
|---------------------|-------|
| api-gateway         | 3000  |
| whatsapp-service    | 3333  |
| scheduling-service  | 3334  |
| front (Vite, dev)   | 5173  |

Todos escutam só em `127.0.0.1` por padrão. O navegador fala apenas com o gateway.
