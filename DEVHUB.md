# DevHub AI Studio

Versão própria da **DevHub Brasil** (https://devhubbrasil.com) baseada no
[Cherry Studio](https://github.com/CherryHQ/cherry-studio), código aberto sob **AGPL-3.0**
(ver `LICENSE` e os créditos no "Sobre" do aplicativo). A marca Cherry Studio pertence aos
seus autores; este produto não é endossado por eles.

## O que muda em relação ao upstream

- Nome, logo, ícones, splash e instaladores **DevHub AI Studio** (preto + laranja).
- `appId` próprio (`com.devhubbrasil.aistudio`), executável, protocolo `devhubaistudio://`
  e pasta de dados próprios — não sobrescreve uma instalação do Cherry Studio.
- **Provedor DevHub Brasil pré-configurado** (OpenAI-compatível,
  `https://api.devhubbrasil.com/v1`): o cliente cola a chave `dh_...` do console e os
  modelos são sincronizados de `GET /v1/models`. Os demais provedores (OpenAI, Anthropic,
  Gemini, DeepSeek, OpenRouter, Ollama etc.) continuam disponíveis com chave própria.
- Português brasileiro (`pt-BR`) como idioma padrão, tema escuro preto + laranja.
- Sem telemetria, sem anúncios oficiais, sem envio de diagnóstico e **sem atualização
  automática a partir do upstream** nesta etapa: os serviços embutidos Cherry
  (conta/cloud, modelo padrão forçado, catálogo remoto, feed de update) estão desligados
  ou removidos do padrão. Nada é enviado a servidores da DevHub sem ação do usuário
  (as chamadas de modelo vão ao provedor que o usuário configurar).

## Como rodar e compilar

Pré-requisitos fixados pelo repositório: Node da linha indicada em `.node-version` e o
pnpm do campo `packageManager` do `package.json` (via Corepack).

```bash
pnpm install --frozen-lockfile
pnpm dev            # desenvolvimento
pnpm build:linux    # AppImage + DEB + RPM (x64 e arm64)
pnpm build:win      # instalador NSIS + portable (rodar no Windows/CI)
pnpm build:mac      # DMG + ZIP Intel/Apple Silicon (rodar no macOS/CI)
```

No Linux, compilar o módulo nativo `selection-hook` exige os headers de
X11/Xtst/Xfixes/Xi, libevdev e Wayland (`libxtst-dev libxfixes-dev libxi-dev
libevdev-dev libwayland-dev` no Ubuntu).

## Sincronizar com o upstream

A base desta branch é o commit registrado no relatório da etapa 2
(`~/workspace/goals/devhub-ai-studio/files/02-personalizacao-e-build.md` no ambiente de
trabalho da DevHub). Para atualizar:

1. `git fetch upstream` (remote `https://github.com/CherryHQ/cherry-studio.git`).
2. Escolher uma **release estável** (não acompanhar `main` diariamente) e fazer merge
   na branch `devhub-ai-studio`, resolvendo conflitos preferindo a camada DevHub
   (marca, defaults, provedor, serviços desligados).
3. Regenerar o que é gerado: catálogo de provedores
   (`pnpm --filter @cherrystudio/provider-registry run generate`),
   `pnpm gen:system-provider-ids`, preferências (`pnpm data:generate`) e tema
   (`pnpm --filter @cherrystudio/ui run theme:build`).
4. Rodar typecheck, testes relevantes e build de cada sistema antes de publicar.

## Obrigações AGPL-3.0 ao distribuir

- Publicar o **código-fonte correspondente** da versão distribuída sob AGPL-3.0,
  junto com os instaladores (ou oferta escrita válida).
- Preservar `LICENSE`, avisos de copyright e os créditos ao Cherry Studio.
- Não usar a marca/logo Cherry Studio como identidade do produto.
- App "premium fechado" derivado exigiria licença comercial dos autores; o modelo
  DevHub é app aberto e receita no passe/API.
- Atenção: `resources/cherry-studio/license.html` traz um texto de licenciamento
  segmentado dos autores — revisar juridicamente antes da distribuição pública.

## Pendências conhecidas

- Repositório GitHub próprio e feed de atualização DevHub (hoje desligado).
- Assinatura de código Windows e notarização macOS.
- Revisão completa da tradução pt-BR (base inicial adaptada do pt-PT).
- Remoção definitiva do código de conta/cloud Cherry (hoje só desligado do padrão).
