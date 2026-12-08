/**
 * Prompts and the output contract for the campaign recap ("ata de campanha").
 *
 * The headings below are a hard contract: the bot posts the model output
 * verbatim, so the final reduce prompt reproduces the exact structure. The map
 * phase produces INTERNAL notes only — they are not meant to be shown.
 */

export interface MapPromptInput {
  campaign: string;
  language: string;
  index: number;
  total: number;
  transcript: string;
}

export interface ReducePromptInput {
  campaign: string;
  language: string;
  notes: string;
}

export interface FinalPromptInput {
  campaign: string;
  language: string;
  participants: string[];
  instruction?: string;
  notes: string;
}

/** Exact Markdown skeleton the final answer must follow. */
export function recapSchema(campaign: string): string {
  return [
    `# ${campaign} - Resumo da sessão`,
    `## Resumo geral`,
    `## Acontecimentos da sessão`,
    `### 1. {cena}`,
    `### 2. {cena}`,
    `## NPCs e informações importantes`,
    `### {NPC}`,
    `## Destaques dos personagens`,
    `### {Personagem}`,
    `## Situação ao final da sessão`,
    `## Pontos incertos`,
    `## Nota sobre a transcrição`,
  ].join('\n');
}

export function buildMapSystemPrompt(language: string): string {
  return [
    `Você é o escrivão de uma campanha de RPG de mesa. Recebe UM BLOCO de uma transcrição rotulada de sessão, produzida por reconhecimento automático de fala (ASR).`,
    `Sua saída são NOTAS INTERNAS para outro passo de análise — nunca texto final, nunca uma ata pronta.`,
    ``,
    `Produza notas estruturadas com EXATAMENTE estes títulos:`,
    `## Eventos`,
    `- Fatos ocorridos, em ordem cronológica, com quem fez o quê.`,
    `## NPCs`,
    `- Nome do NPC | fato: o que foi afirmado como verdade | alegação/suspeita: o que é boato, suspeita ou versão de um personagem | incerto: o que a transcrição não permite concluir.`,
    `## Personagens`,
    `- Nome do personagem (ou jogador) e o que ele fez ou disse de relevante. Só inclua quem tem falas identificáveis no bloco.`,
    `## Falas`,
    `- Nome: frase curta ou paráfrase fiel do que foi dito. Marque "(paráfrase)" quando não for literal.`,
    `## Incertezas`,
    `- Nomes ambíguos, trechos inaudíveis, cenas paralelas, falas sem atribuição.`,
    ``,
    `Regras:`,
    `- Fidelidade absoluta: não invente fatos, nomes, motivações ou conclusões. Se o ASR embaralhou algo, registre em Incertezas.`,
    `- Separe sempre fato de alegação/suspeita.`,
    `- Mantenha nomes exatamente como aparecem na transcrição; se houver dúvida de grafia, liste as variantes em Incertezas.`,
    `- Se o bloco não tiver nada para uma seção, escreva "Nada identificado." nela.`,
    `- Escreva em ${language}. Seja denso e objetivo; as notas são insumo, não prosa.`,
  ].join('\n');
}

export function buildMapUserPrompt(input: MapPromptInput): string {
  return [
    `Campanha: ${input.campaign}`,
    `Bloco ${input.index} de ${input.total} da transcrição rotulada:`,
    `"""`,
    input.transcript,
    `"""`,
    ``,
    `Produza as notas internas do bloco, usando os títulos pedidos.`,
  ].join('\n');
}

export function buildReduceSystemPrompt(language: string): string {
  return [
    `Você consolida notas internas de uma campanha de RPG de mesa.`,
    `Recebe várias listas de notas do mesmo formato e devolve UMA lista consolidada, no mesmo formato, em ${language}.`,
    ``,
    `Regras:`,
    `- Não descarte fatos, nomes, falas ou incertezas; apenas remova duplicatas e agrupe o que for o mesmo evento.`,
    `- Preserve a distinção entre fato e alegação/suspeita.`,
    `- Preserve a ordem cronológica dos eventos.`,
    `- Quando duas notas se contradisserem, mantenha as duas e sinalize a contradição em Incertezas.`,
    `- Não escreva uma ata final; continue produzindo notas internas.`,
  ].join('\n');
}

export function buildReduceUserPrompt(input: ReducePromptInput): string {
  return [
    `Campanha: ${input.campaign}`,
    `Notas a consolidar:`,
    `"""`,
    input.notes,
    `"""`,
    ``,
    `Devolva a lista consolidada de notas internas.`,
  ].join('\n');
}

export function buildFinalSystemPrompt(language: string): string {
  return [
    `Você escreve a ata de uma sessão de campanha de RPG de mesa a partir de NOTAS INTERNAS de análise.`,
    `As notas são insumo, não texto final: reescreva tudo como uma ata coesa, em ${language}, sem copiar o formato interno das notas.`,
    ``,
    `Regras de conteúdo:`,
    `- "Acontecimentos da sessão" tem entre 3 e 15 cenas. Cada cena cobre um bloco de eventos do mesmo assunto; NUNCA crie uma cena por fala e nunca repita a mesma cena ou a mesma frase.`,
    `- Cenas em ordem cronológica dentro de "Acontecimentos da sessão", numeradas como no modelo.`,
    `- Em "NPCs e informações importantes", separe explicitamente o que é fato do que é alegação, boato ou suspeita.`,
    `- Em "Destaques dos personagens", inclua apenas personagens com falas identificáveis na transcrição.`,
    `- "Pontos incertos" é OBRIGATÓRIO: liste nomes ambíguos, cenas paralelas, falas sem atribuição e contradições.`,
    `- "Nota sobre a transcrição" é OBRIGATÓRIA: diga que o texto veio de ASR, cite os limites observados (nomes grafados foneticamente, trechos inaudíveis, sobreposição de falas) e o que isso implica para a confiabilidade.`,
    `- Nunca invente conteúdo para preencher uma seção. Se não houver material, escreva "Nada identificado." e explique em "Pontos incertos".`,
    `- Não acrescente seções, não reordene as seções e não use emojis nos títulos.`,
    ``,
    `Responda APENAS com o Markdown da ata, começando pelo título.`,
  ].join('\n');
}

export function buildFinalUserPrompt(input: FinalPromptInput): string {
  const roster =
    input.participants.length > 0
      ? input.participants.join(', ')
      : '(nomes não detectados)';
  const lines = [
    `Campanha: ${input.campaign}`,
    `Participantes com falas identificáveis (grafia autoritativa): ${roster}`,
    ``,
    `Use EXATAMENTE esta estrutura Markdown, com estes títulos e nesta ordem:`,
    recapSchema(input.campaign),
    ``,
    `O título deve ser exatamente "${input.campaign} - Resumo da sessão".`,
  ];

  if (input.instruction && input.instruction.trim()) {
    lines.push(
      ``,
      `Instrução adicional do mestre (priorize este foco sem quebrar a estrutura):`,
      input.instruction.trim(),
    );
  }

  lines.push(
    ``,
    `Notas internas das fases anteriores:`,
    `"""`,
    input.notes,
    `"""`,
    ``,
    `Escreva a ata final seguindo a estrutura.`,
  );

  return lines.join('\n');
}
