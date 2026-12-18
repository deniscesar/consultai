# Implantação com Docker (VM ARM + Portainer)

Tudo sobe com o [`docker-compose.yml`](../docker-compose.yml) da raiz. As imagens são construídas na própria VM
(as bases `node:22-bookworm-slim` e `nginx:alpine` têm versão ARM64).

```
navegador ──► front (nginx, porta PANEL_PORT) ──/api──► api-gateway ──► whatsapp-service ──► WhatsApp
                                                              └────────► scheduling-service ──► Simples Dental
```

Só o **front** fica exposto. Os outros serviços ficam na rede interna do Docker.

## 1. Prepare as variáveis

**Jeito mais fácil:** no seu computador, na raiz do projeto, rode

```bash
bash deploy/gerar-stack-env.sh
```

Ele pergunta os dados do Simples Dental e a senha do painel, gera chaves novas e cria `deploy/stack.env`
(que não vai para o git). Copie o conteúdo para o Portainer (no Mac: `pbcopy < deploy/stack.env`).

> Todas as variáveis obrigatórias precisam ter valor. Colar o modelo com linhas vazias dá o erro
> `required variable … is missing a value`.

Ou, manualmente, use [`stack.env.example`](stack.env.example) como modelo e gere valores **novos**:

```bash
openssl rand -hex 32      # rode 3 vezes: SESSION_SECRET, WHATSAPP_API_KEY, SCHEDULING_API_KEY
cd back/api-gateway && npm run hash-password    # ADMIN_PASSWORD_HASH (no seu computador)
```

## 2a. Subir pelo Portainer (recomendado)

1. **Stacks → Add stack → Repository**
2. **Repository URL:** `https://github.com/deniscesar/consultai`, **reference:** `refs/heads/master`,
   **Compose path:** `docker-compose.yml`
3. Repositório privado: ligue **Authentication** e use um *Personal Access Token* do GitHub (permissão de leitura).
4. **Environment variables → Advanced mode:** cole o conteúdo do seu `stack.env` preenchido.
5. **Deploy the stack.** O primeiro deploy demora alguns minutos (compila as imagens na VM).

Para atualizar depois de um `git push`: abra a stack → **Pull and redeploy**. As imagens são sempre
reconstruídas a partir do código (`pull_policy: build`), então a opção *Re-pull image* não é necessária.
Os volumes com a sessão do WhatsApp e as configurações são mantidos.

## 2b. Ou pelo terminal da VM

```bash
git clone https://github.com/deniscesar/consultai.git && cd consultai
cp deploy/stack.env.example .env    # preencha
docker compose up -d --build
docker compose ps                   # todos "healthy"
```

Atualizar: `git pull && docker compose up -d --build`.

## 3. Depois de subir

1. Abra `http://IP-DA-VM:8080` e entre com `ADMIN_USERNAME` e a senha.
2. **WhatsApp:** leia o QR code com o celular da clínica (a sessão do computador de desenvolvimento não vem junto).
   > Desligue o whatsapp-service do computador de desenvolvimento antes, para não ter dois serviços respondendo
   > aos mesmos pacientes.
3. **Configurações → Atendimento:** confira o horário de atendimento e os feriados.
4. **Configurações → Profissionais:** confira as profissionais e ligue o envio automático de cada profissional (e o horário) quando estiver tudo certo.
5. **Confirmações → Ver prévia** para conferir antes do primeiro envio.

## Dados (volumes)

| Volume            | Conteúdo                                                  |
|-------------------|-----------------------------------------------------------|
| `whatsapp-data`   | Sessão do WhatsApp, textos/configurações, registro de confirmações e cobranças enviadas |
| `scheduling-data` | Profissionais, horário de atendimento, feriados           |

Não apague os volumes: perder `whatsapp-data` exige ler o QR code de novo e pode reenviar confirmações do dia.
Para backup: `docker run --rm -v consultai_whatsapp-data:/d -v $PWD:/b alpine tar czf /b/whatsapp-data.tgz -C /d .`

## HTTPS

Para acessar fora da rede local, coloque o painel atrás de um proxy com certificado (ex.: Nginx Proxy Manager,
Traefik ou Caddy) apontando para a porta `PANEL_PORT`, e use `COOKIE_SECURE=true`.
Não exponha a porta do painel direto na internet sem HTTPS.

## Problemas comuns

- **Stack não sobe com "defina …":** falta uma variável obrigatória.
- **Login sempre "usuário ou senha inválidos":** gere o hash de novo com `npm run hash-password` (formato `scrypt:…`).
- **"pull access denied for consultai/…":** as imagens não ficam no Docker Hub, são construídas na VM.
  Garanta que o `docker-compose.yml` tem `pull_policy: build` (versão atual do repositório).
- **Logs:** no Portainer, clique no contêiner → *Logs*; ou no painel, tela **Logs**.
