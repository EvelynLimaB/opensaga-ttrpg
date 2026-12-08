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

/**
 * Sectioned final pass.
 *
 * A single call asking for the whole ata collapses on small local models: they
 * drop a heading, or turn every utterance into a scene. Generating one section
 * per call keeps each prompt narrow and each answer short, which is what makes
 * an 8B model usable at all.
 */

export type RecapSectionId =
  | 'overview'
  | 'events'
  | 'npcs'
  | 'characters'
  | 'state'
  | 'uncertain'
  | 'transcriptNote';

export interface RecapSectionSpec {
  id: RecapSectionId;
  heading: string;
  maxTokens: number;
}

export const RECAP_SECTIONS: RecapSectionSpec[] = [
  { id: 'overview', heading: '## Resumo geral', maxTokens: 700 },
  { id: 'events', heading: '## Acontecimentos da sessão', maxTokens: 2500 },
  { id: 'npcs', heading: '## NPCs e informações importantes', maxTokens: 1800 },
  { id: 'characters', heading: '## Destaques dos personagens', maxTokens: 1200 },
  { id: 'state', heading: '## Situação ao final da sessão', maxTokens: 600 },
  { id: 'uncertain', heading: '## Pontos incertos', maxTokens: 800 },
  { id: 'transcriptNote', heading: '## Nota sobre a transcrição', maxTokens: 500 },
];

export interface SectionPromptInput {
  campaign: string;
  language: string;
  participants: string[];
  instruction?: string;
  notes: string;
}

const SECTION_INSTRUCTIONS: Record<RecapSectionId, string[]> = {
  overview: [
    'Escreva UM parágrafo (80 a 150 palavras) resumindo a sessão inteira: onde começou, o que mudou e como terminou.',
    'Não use listas nem títulos. Não repita o título da campanha.',
  ],
  events: [
    'Escreva APENAS as cenas, cada uma como "### N. Título curto" seguida de um parágrafo curto.',
    'Use entre 3 e 15 cenas, agrupando falas do mesmo assunto em uma única cena.',
    'NUNCA crie uma cena por fala. Não repita a mesma cena. Numere em ordem cronológica começando em 1.',
    'Não escreva o título da seção, apenas as cenas.',
  ],
  npcs: [
    'Para cada NPC relevante, escreva "### Nome" e então três linhas curtas: "Fato:", "Alegação/suspeita:" e "Incerto:".',
    'Separe sempre o que foi afirmado como verdade do que é boato ou versão de um personagem.',
    'Se não houver NPC identificável, escreva "Nada identificado."',
  ],
  characters: [
    'Para cada personagem de jogador com falas identificáveis, escreva "### Nome" e um parágrafo curto do que ele fez ou decidiu.',
    'Não invente personagens. Se um nome do elenco não aparecer na transcrição, não o inclua.',
  ],
  state: [
    'Em 2 a 5 frases, diga onde o grupo está, o que ficou pendente e qual é a ameaça imediata ao fim da sessão.',
    'Sem listas e sem títulos.',
  ],
  uncertain: [
    'Liste em bullets (- ) apenas o que a transcrição não permite concluir: nomes ambíguos, cenas paralelas, falas sem atribuição, contradições.',
    'Se não houver nada, escreva "Nada identificado."',
  ],
  transcriptNote: [
    'Em 2 a 4 frases, avise que a ata veio de transcrição automática (ASR) e cite os limites concretos observados nesta sessão.',
    'Não invente limitações que não apareçam nas notas.',
  ],
};

export function buildSectionSystemPrompt(section: RecapSectionId, language: string): string {
  return [
    `Você é o escrivão de uma campanha de RPG de mesa e está escrevendo UMA seção da ata da sessão.`,
    `As notas abaixo vêm de uma análise anterior da transcrição (ASR) e são insumo, não texto final.`,
    ``,
    ...SECTION_INSTRUCTIONS[section],
    ``,
    `Regras gerais:`,
    `- Fidelidade absoluta: não invente fatos, nomes, motivações ou conclusões ausentes das notas.`,
    `- Escreva em ${language}.`,
    `- Responda apenas com o conteúdo da seção, sem o título dela e sem cercas de código.`,
  ].join('\n');
}

export function buildSectionUserPrompt(
  section: RecapSectionId,
  input: SectionPromptInput,
): string {
  const roster =
    input.participants.length > 0 ? input.participants.join(', ') : '(nomes não detectados)';
  const lines = [
    `Campanha: ${input.campaign}`,
    `Participantes com falas identificáveis (grafia autoritativa): ${roster}`,
  ];

  if (input.instruction && input.instruction.trim()) {
    lines.push(
      ``,
      `Instrução adicional do mestre (respeite sem mudar o formato da seção):`,
      input.instruction.trim(),
    );
  }

  lines.push(
    ``,
    `Notas da sessão:`,
    `"""`,
    input.notes,
    `"""`,
    ``,
    `Escreva agora o conteúdo da seção "${RECAP_SECTIONS.find((s) => s.id === section)?.heading}".`,
  );

  return lines.join('\n');
}

/** Assemble the final markdown in the exact heading order. */
export function assembleRecap(
  campaign: string,
  parts: Record<RecapSectionId, string>,
): string {
  const blocks = [`# ${campaign} - Resumo da sessão`];
  for (const section of RECAP_SECTIONS) {
    const body =
      (parts[section.id] || '')
        .trim()
        .replace(/^##\s+[^\n]*\n+/, '')
        .trim() || 'Nada identificado.';
    blocks.push(`${section.heading}\n\n${body}`);
  }
  return `${blocks.join('\n\n')}\n`;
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
