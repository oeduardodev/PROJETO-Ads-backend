# Catálogo na Vercel

## Acesso à curadoria

Use o computador autorizado, com Node 24 e uma sessão da Vercel que tenha acesso ao projeto `alem-do-sisu-api`. Na raiz do backend, uma instalação nova requer `pnpm install --frozen-lockfile` e `pnpm --filter @alem-do-sisu/api build`. O repositório precisa estar vinculado ao projeto correto na Vercel.

```powershell
# No Windows, informe o identificador da sua conta administrativa
powershell.exe -File .\scripts\open-admin.ps1 -Subject seu_usuario

# Para emitir somente o código
npx.cmd vercel env run -e production -- node apps/api/admin-code.mjs seu_usuario
```

Se a CLI pedir autenticação, execute `npx.cmd vercel login`. Cole o código em [Acesso ao painel](https://alem-do-sisu.vercel.app/admin/login). Ele expira em cinco minutos. Emitir outro invalida o código anterior. A sessão fica em memória por até 30 minutos. Use **Sair da sessão** para revogar o acesso no servidor. Após recarregar a aba, gere outro código.

O script para Windows abre a seção **Fontes** e exibe o código no terminal. Se houver um primeiro código protegido pela conta do Windows na pasta local ignorada `.vercel`, o script o usa uma vez e remove o arquivo. Nas próximas entradas, o script pede login na Vercel se necessário para emitir um novo código.

O utilitário cria a identidade administrativa local informada no primeiro uso. Se o identificador for omitido, usa `owner`. Mantenha o acesso ao banco de produção restrito à equipe responsável. O utilitário não reativa contas desativadas. Não coloque credenciais em arquivos versionados nem envie códigos por chat.

## Autorização em lote

1. Em **Fontes**, marque as fontes desejadas ou use **Marcar todas**. A seleção considera todas as páginas e se limita aos rascunhos elegíveis. Desmarque os endereços que ainda não conferiu. Apenas administradores têm essa opção.
2. Use **Autorizar selecionadas**. Confira as instituições e URLs. A lista de fontes cadastradas pode conter endereços antigos, inclusive após a troca do portal de uma instituição.
3. Registre a justificativa comum e confirme que verificou a origem, as regras de acesso e o uso de trechos pelo Gemini. **Cancelar** permite ajustar a seleção sem gravar a autorização.
4. Clique em **Confirmar autorização**. O servidor valida as URLs e a elegibilidade novamente, registra uma auditoria por fonte e ativa o lote em uma única transação. O limite é de 500 por operação. Em caso de conflito, atualize a lista e revise a seleção.
5. A coleta fica disponível na agenda. Para examinar um edital imediatamente, abra **Revisões**. A publicação permanece individual e exige revisão de evidências.

## Revisão de um edital

1. Abra **Revisões**. Confira a instituição, a fonte e o documento original.
2. Verifique as regras de acesso e as permissões para coleta periódica no domínio e processamento de trechos por IA. Somente depois use **Autorizar fonte e ler documento**. A justificativa e a identidade do administrador ficam registradas. A autorização ativa a fonte mesmo se o site falhar durante a leitura.
3. Confira cada trecho com o original. O PDF ou HTML fica em memória durante a leitura. O banco guarda o hash, a procedência e trechos de evidência. Documentos digitalizados sem texto exigem conferência adicional. Uma indicação de página não comprova prazo aberto.
4. Use as correções para registrar os fatos comprovados, inclusive gratuidade e participação fora do SiSU regular. Selecione as evidências, justifique e aprove apenas quando não houver pendências críticas. Rejeite itens fora do escopo.
5. Confira a página pública. O catálogo mostra links de descoberta e identifica separadamente os detalhes revisados. Processos ocultos ou rejeitados são excluídos do feed servido pelo banco.

## Operação

- O GitHub Actions do frontend consulta as fontes a cada seis horas. A identidade temporária do workflow permite classificar lotes pelo backend e sincronizar o JSON validado. A chave Gemini fica na API.
- A sincronização preserva as decisões editoriais. Portais gerais não geram processos. Cada URL de edital gera no máximo um rascunho importado.
- A Vercel agenda uma sincronização e uma execução limitada das filas por dia às 09h45 UTC. Até dez leituras de editais pendentes de fontes autorizadas entram no lote. A fila volta a ser consumida nas execuções seguintes. A agenda está em `vercel.json`.
- Em caso de falha da fonte, a coleta preserva os últimos links. Confira a data de cada link e a seção **Estado das fontes**. Erros de acesso não autorizam ignorar robots.txt ou desativar validação de certificados.
- Na leitura de editais o Worker seleciona até 24 trechos de até 480 caracteres com termos relacionados ao ingresso. Filtros procuram sinais de contatos pessoais e listas de candidatos. Eles podem falhar. Confira o conteúdo antes de autorizar uma fonte e revise os trechos antes de publicar.
- Os alertas são buscas salvas no próprio navegador. Ao visitar a página de oportunidades, o estudante pode consultar os novos links, marcar como lidos e remover o alerta. Não há disparo de mensagens externas.
