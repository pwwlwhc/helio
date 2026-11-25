# Hélio

Agenda pessoal que transforma texto livre em compromissos para revisão. Escreva, por exemplo, “Tenho prova de algoritmos na próxima quinta-feira às 14h e dentista amanhã às 16h”. Depois de confirmar os rascunhos, você pode abrir, editar ou excluir os compromissos na agenda mensal.

## Executar localmente

Use Node.js 22.13+ na linha 22, Node.js 24 ou Node.js 26+. Na raiz do repositório:

```bash
cd helio
npm ci
cp .env.example .env.local
```

Preencha `DEEPSEEK_API_KEY` em `.env.local`. O exemplo indica os valores padrão de `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_MODEL` e `APP_TIMEZONE`. Reinicie o servidor após modificar o arquivo. Abra [localhost:3000](http://localhost:3000) com o servidor em execução.

```bash
npm run dev
```

A agenda abre sem uma chave. Uma tentativa de extração informa que a configuração está ausente. Com a chave configurada, cada envio pode consumir créditos da DeepSeek. O projeto foi desenhado para uso local nesta etapa. A rota de extração não tem autenticação nem limitação por usuário. Mantenha-a em ambiente privado enquanto essa proteção estiver pendente.

## Fluxo e arquitetura

```mermaid
flowchart LR
    A["Entrada em português"] --> R["POST /api/organize"]
    R --> S["Serviço de extração"]
    S --> D["SDK openai → DeepSeek Responses API"]
    D --> V["Zod + data, horário e evidência"]
    V --> H["Revisão humana"]
    H --> P["Compromissos confirmados no navegador"]
    P --> C["FullCalendar"]
```

| Código | Papel |
|---|---|
| [app/api/organize/route.ts](app/api/organize/route.ts) | Aceita JSON com até 2.000 caracteres de texto. Limita o corpo a 16 KiB, valida a entrada e traduz falhas em mensagens seguras. |
| [lib/ai/organize.ts](lib/ai/organize.ts) | Prepara a entrada, envia a data de referência e o fuso, gera o JSON Schema a partir do contrato Zod e valida a resposta recebida. |
| [lib/ai/provider.ts](lib/ai/provider.ts) | Adaptador da DeepSeek pela Responses API. Modelo inicial `deepseek-flash`, raciocínio desabilitado, timeout de 20 segundos, sem retentativas automáticas nem ferramentas. |
| [lib/ai/prompt.ts](lib/ai/prompt.ts) | Prompt de sistema completo e versionado. Define a política de extração literal, campos desconhecidos, categorias de compromisso e tratamento do texto como dado. |
| [lib/events/schema.ts](lib/events/schema.ts) | Contratos tipados para entrada, resposta do modelo e compromisso usado pela aplicação. |
| [lib/events/appointments.ts](lib/events/appointments.ts) | Normalização, verificação do trecho literal, regras de confirmação, deduplicação e adaptação ao FullCalendar. |
| [lib/dates/calendar-date.ts](lib/dates/calendar-date.ts) | Data de referência no fuso configurado, resolução de datas civis e validação do formato de horários. |
| [components/assistant/Organizer.tsx](components/assistant/Organizer.tsx) | Envio, fila de revisão, confirmação individual ou em lote, edição e exclusão. |
| [lib/storage/calendar-storage.ts](lib/storage/calendar-storage.ts) | Leitura e gravação da agenda no `localStorage` sob chave versionada. |

O modelo recebe o texto como dado em uma mensagem distinta das instruções. O JSON Schema restringe a estrutura. A aplicação valida novamente com Zod e aplica regras semânticas. Uma resposta vazia, truncada, recusada ou inválida gera um erro na interface. Não há gravação por ação do modelo. A chave fica no Route Handler e só pode ser usada com o host oficial da DeepSeek. Os logs do adaptador registram duração, status e contagem de tokens quando retornada, sem incluir o texto, a saída ou erros brutos do provedor.

## Contrato e política de datas

Cada compromisso tem ID, título, descrição opcional, data civil `AAAA-MM-DD`, início/fim/horário limite opcionais em `HH:mm`, fuso IANA, categoria, local opcional, tipo, trecho de origem, motivo opcional de ambiguidade e estado. Os tipos são `timed`, `all_day`, `deadline` e `unknown`. Os estados são `pending`, `confirmed` e `discarded`. O motivo de ambiguidade e as regras de confirmação determinam se a revisão ainda está pendente.

- Hoje e amanhã usam a data civil de `APP_TIMEZONE`. Um dia da semana isolado significa a próxima ocorrência, incluindo hoje. “Próxima sexta” significa a primeira sexta estritamente depois de hoje.
- Se o texto omite o ano, usa-se o ano corrente quando dia e mês ainda não passaram, ou o próximo ano. Datas inexistentes e conflitos entre data e dia da semana são sinalizados para revisão.
- O LLM identifica referências semânticas. O código resolve as referências relativas e valida datas, horários, ordem início/fim e presença literal do trecho. Ambiguidades retornadas pelo modelo exigem revisão explícita.
- Um compromisso com data e sem horário pode ser confirmado. A grade o mostra no dia correspondente, com horário apenas quando informado. Um prazo sem hora é válido e aparece na faixa de dia inteiro da grade, preservando o tipo prazo. Não se presume duração de eventos.
- A agenda usa datas e horas civis no fuso da aplicação como rótulos. Ela não converte os horários para o fuso do navegador. A detecção inicial de duplicatas compara título, data, horários, tipo, fuso, categoria, local e descrição, com normalização de texto.

## Verificações e limites

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run start
```

Os testes do Vitest simulam o transporte HTTP do SDK e não precisam de chave. [Exemplos rotulados](tests/evaluation-cases.json) são dados iniciais para uma avaliação futura do modelo real. O navegador guarda somente os compromissos confirmados. Rascunhos são mantidos na sessão da página. A agenda é específica para o navegador e a origem web. Eventos que atravessam a meia-noite ainda não podem representar data final distinta.

PDF, OCR, Google Calendar, OAuth e armazenamento externo estão fora das duas fases iniciais.

## Documentos

Na aba **Enviar documento**, selecione ou arraste um PDF com camada de texto, TXT ou Markdown em UTF-8. Clique em **Identificar compromissos**. Escolha quais grupos encontrados quer revisar, como aulas, provas ou entregas. Revise a evidência e as pendências antes de confirmar. Depois de salvar um item com tag, você pode aplicá-la aos rascunhos restantes daquele envio. Com uma chave configurada, o envio pode consumir créditos da DeepSeek.

Para testar com um PDF real, use um plano de ensino com texto selecionável e compare os rascunhos com as páginas exibidas. O PDF sintético [`cronograma.pdf`](tests/fixtures/cronograma.pdf) inclui duas páginas, uma prova, uma entrega e uma data de publicação. Se o ano de uma data não puder ser identificado, preencha a data na revisão. Se quiser testar a leitura local sem consumir créditos, use `npm test`. O teste lê esse PDF de verdade e simula somente o provedor.

```text
Upload multipart → validação e leitura local → texto por página
→ blocos com sobreposição → DeepSeek e validação por bloco
→ consolidação com evidências → revisão → agenda local
```

| Limite configurável | Padrão | Máximo aceito |
|---|---:|---:|
| `DOCUMENT_MAX_MB` | 10 MiB | 20 MiB |
| `DOCUMENT_MAX_PAGES` | 30 | 100 |
| `DOCUMENT_MAX_CHARACTERS` | 60.000 | 160.000 |
| `DOCUMENT_MAX_CALLS` | 12 | 30 |

O servidor valida o tamanho durante a leitura do formulário, confere a assinatura do PDF ou decodifica UTF-8 estrito. O PDF.js extrai apenas texto. Para tabelas reconhecidas, as linhas e colunas são reconstruídas pelas coordenadas dos trechos no PDF. Para os demais documentos, vale a ordem de leitura do extrator. Tabelas complexas, colunas em ordem incomum e PDFs digitalizados podem exigir um arquivo mais simples. PDFs sem texto, corrompidos ou criptografados recebem mensagens específicas. Quando só algumas páginas não têm texto, a interface informa quais foram puladas.

A unidade inicial de processamento é a página do PDF ou o arquivo inteiro para TXT e Markdown. Cronogramas tabulares reconhecidos geram blocos de até oito linhas datadas com conteúdo, sem sobreposição durante a divisão. O servidor verifica se a evidência está na linha e se os horários retornados aparecem no texto. Blocos de prosa preferem limites de linha ou palavra e usam sobreposição de até 220 caracteres na divisão inicial. Um cabeçalho disponível é enviado separadamente.

Ao detectar excesso de itens ou truncamento da resposta do modelo, o servidor subdivide o bloco dentro do orçamento de chamadas. Se as duas partes estiverem completas, o servidor usa os resultados das partes. Se uma parte falhar, tenta preservar os rascunhos do bloco original cuja evidência estiver na parte incompleta. Limites de chamadas, o orçamento de 90 segundos para inferência e respostas incompletas geram avisos na interface. O modelo para documentos usa temperatura zero no modo sem raciocínio. As configurações do fluxo de texto livre permanecem próprias.

As fontes documentais são opcionais no contrato de compromissos já armazenados. Cada evidência contém arquivo, página quando verificável, trecho e indicador de verificação literal. Trechos ausentes no texto extraído exigem revisão explícita e não recebem página presumida. O arquivo binário é processado em memória e não é salvo nem enviado ao modelo. A agenda local guarda apenas os compromissos confirmados e suas evidências, que podem conter informações do documento.

Datas explícitas prevalecem. Nas datas sem ano, vale um ano inequívoco do documento ou o ano informado pelo usuário. Sem nenhum dos dois, a data fica pendente. O ano do upload nunca é presumido para documentos. Um mês fora do semestre informado gera aviso para revisão. A comparação usa janeiro a junho e julho a dezembro e pode precisar de ajuste humano em calendários acadêmicos atípicos.

## Avaliar a extração real

```bash
HELIO_ALLOW_PAID_EVAL=1 npm run eval:llm
```

Execute esse comando somente quando quiser autorizar chamadas pagas. Ele carrega `.env.local` se existir e usa os seis [exemplos de texto](tests/evaluation-cases.json) e os três [documentos sintéticos rotulados](tests/document-evaluation-cases.json). A suíte normal usa mocks e não executa a avaliação.

A comparação é um pareamento um a um por alias de título, após normalizar caixa, acentos e pontuação. Se vários resultados têm o mesmo alias, o script prefere data e horários rotulados corretos para desempatar. Precisão é a proporção dos resultados pareados entre os extraídos. Recall é a proporção dos resultados pareados entre os esperados. Acurácia de datas e horários considera apenas os pares e os campos rotulados, incluindo ausência explícita. Um resultado sem par conta como falso positivo e candidato a compromisso inventado. É preciso revisão manual para distinguir invenções de paráfrases ausentes na lista de aliases. A evidência documental não verificada é contada separadamente.

O relatório indica casos parciais ou com falha, contagens por caso, latência ponta a ponta (p50 e p95 agregados) e tokens de entrada e saída quando o provedor os reporta. Para casos sem resposta, itens esperados contam como falsos negativos. Os resultados dos testes com mocks não medem a precisão da DeepSeek.


### Repetir a avaliação do cronograma de Algoritmos I

O arquivo PDF real fica fora do Git. Para usar os 31 itens rotulados e repetir a mesma extração de 2 a 5 vezes, execute somente com autorização para chamadas pagas:

```bash
HELIO_ALLOW_PAID_EVAL=1 HELIO_EVAL_PDF="$HOME/Downloads/cronograma_alg1_2026-2.pdf" HELIO_EVAL_REPEATS=3 npm run eval:llm
```

Nesse modo, a identidade esperada é página, linha visual reconstruída e categoria. A data e os horários são avaliados separadamente. O relatório também calcula F1, duplicatas residuais, candidatos inventados, chamadas por execução e similaridade de Jaccard entre pares de execuções, com base em linha, categoria, data e horários. Candidatos não pareados precisam de inspeção manual. O gabarito corresponde ao PDF específico, e o código de extração não depende dele.
