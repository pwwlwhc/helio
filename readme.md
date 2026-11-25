<p align="center">
  <img width="150" height="150" alt="image" src="https://github.com/user-attachments/assets/f717dcac-e798-497f-a601-7fb820eb8f6d" />
</p>

# Hélio

**Uma agenda pessoal que transforma mensagens e cronogramas em compromissos.**

O Hélio nasceu para reduzir o trabalho de organizar uma agenda acadêmica. Em vez de cadastrar cada aula, prova ou entrega à mão, você pode enviar um plano de ensino, conferir o que foi identificado e escolher o que salvar. Também dá para escrever uma mensagem como “cinema quinta às 19h” ou conversar com o assistente sobre o que já está na agenda.

## O que dá para fazer

- **Importar cronogramas em PDF, TXT ou Markdown.** Escolha quais aulas, provas e entregas quer revisar e confira os trechos de origem antes de salvar.
- **Preencher horários em lote.** Informe uma vez o horário habitual da disciplina e aplique-o às aulas compatíveis. Você também pode guardar o padrão para reutilizar dentro do período de validade.
- **Organizar compromissos com tags e cores.** Use títulos como `ALG - Prova 1` e salve eventos mesmo quando só souber a data.
- **Conversar com a agenda.** Pergunte o que tem amanhã, procure horários livres ou peça um plano de estudos antes de uma prova.
- **Conectar o Google Calendar.** Veja eventos externos junto aos seus compromissos locais e escolha quando publicar.

## Como funciona

```text
Texto ou documento → Extração com DeepSeek → Validação → Revisão → Agenda
```

A DeepSeek interpreta a entrada e sugere compromissos. O código valida a estrutura com Zod, confere datas, horários e evidências e consolida possíveis duplicatas. No chat, a IA escolhe entre ferramentas disponíveis, enquanto o servidor executa as consultas e os cálculos. Inclusões, edições e exclusões propostas pelo assistente passam por confirmação humana.

Os compromissos locais ficam no navegador. O SQLite guarda padrões de horários, propostas do assistente e dados da integração com o Google Calendar.

**Stack** · Next.js · React · TypeScript · DeepSeek · Zod · PDF.js · FullCalendar · SQLite

## Rodar localmente

```bash
cd helio
npm ci
cp .env.example .env.local
npm run dev
```

Abra `http://localhost:3000`. Configure `DEEPSEEK_API_KEY` no `.env.local` para usar a extração e o assistente. A conexão com o Google Calendar é opcional.

Veja o [README técnico](helio/README.md) para os requisitos de Node.js, a configuração do Google Calendar, o mapa do código e os comandos de teste.

*O mascote do Hélio é uma pixel art original criada para o projeto.*
