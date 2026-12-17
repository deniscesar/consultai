# Documentação — Consultai

## Visão geral
Atendimento e confirmação de consultas de pacientes pelo WhatsApp.

## Funcionalidades iniciais (rascunho)
- Cadastro de pacientes e consultas
- Envio automático de lembrete/confirmação antes da consulta
- Paciente responde: confirmar, cancelar ou remarcar
- Atualização do status da consulta conforme a resposta
- Painel para a recepção acompanhar conversas e confirmações

## Pendências

## Regra de envio das confirmações

- De segunda a sexta, às 8h, são enviadas as confirmações das consultas do **dia útil seguinte**.
- Sexta-feira confirma a agenda de **segunda**; segunda confirma terça, e assim por diante.
- Só consultas com status **Agendada (0)** no Simples Dental recebem a confirmação.
- Feriados não recebem envio de consultas (o próximo dia útil é usado).
