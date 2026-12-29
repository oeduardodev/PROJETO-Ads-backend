# Alertas por instituição

Em /alertas, cada pessoa escolhe uma ou mais instituições. O navegador e o e-mail têm preferências independentes. Alterar a seleção exige salvar no canal desejado. As buscas salvas no catálogo ficam neste navegador e não assinam nenhum canal.

## Configuração do backend na Vercel

- Mantenha ALERT_VAPID como segredo JSON com publicKey e privateKey. Use web-push.generateVAPIDKeys() na primeira instalação. A troca de chaves exige novas assinaturas nos navegadores.
- Para ativar o e-mail, verifique um domínio no [Resend](https://resend.com/domains), crie uma chave de envio e configure RESEND_API_KEY como segredo e ALERT_FROM como endereço do remetente desse domínio em Production. Faça novo deploy da API. Enquanto faltar uma variável, a tela informa que o e-mail está indisponível.
- Confira GET /api/v1/alerts. A resposta expõe apenas as instituições, a chave pública de push e a disponibilidade do e-mail.
- Para testar, use um endereço que você controla e confirme o link em até 24 horas. A confirmação substitui as instituições daquele endereço. O link de cancelamento está em cada aviso. Para mudar o domínio do site, atualize a constante site em channels.ts.

## Operação

A sincronização autenticada em /api/v1/official-feed/sync processa a fila, normalmente a cada seis horas pelo GitHub Actions e também pelo cron da Vercel. A primeira aprovação precisa ser posterior à escolha da instituição. A fila mantém um registro por assinatura e processo. Antes do envio, o sistema confere novamente a publicação, o domínio e a assinatura. Alterações de cadastro ou de prazo não disparam avisos. Falhas temporárias voltam à fila por até quatro tentativas. Respostas 404 e 410 do serviço push removem a assinatura vencida.

Os registros de entrega podem ser conferidos por status em alert_deliveries. Evite registrar endereços, chaves ou URLs de confirmação. O cancelamento remove o destino, as escolhas e as entregas. Confirmações pendentes expiram em 24 horas e são removidas na sincronização.
