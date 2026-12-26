import type {
  CheatSheetItem,
  CodeWalkthrough,
  CoverageAudit,
  MindMapBranch,
  NoteTopic,
  QuizDepth,
  QuizQuestion,
  StudentContext,
  StudyLevel,
  TopicExplanation,
} from '../shared/types';
import {
  clamp,
  compressSourceForLlm,
  extractJson,
  extractPartialTopicsFromJson,
  extractSourceOutline,
  isBoilerplateChunk,
  logError,
  logInfo,
  rankSentencesBM25TextRank,
  splitTextIntoSections,
  stripSyllabusBoilerplate,
  tokenizeKeywords,
  type SourceOutlineSection,
  type WorkerEnv,
} from './utils';
import { resolveAccurateCodeWalkthrough } from './codeAnalyzer';
import {
  isCircuitOpen,
  recordCircuitFailure,
  recordCircuitSuccess,
  TIMEOUT_MS,
} from './resilience';

const BADGE_COLORS: NoteTopic['badgeColor'][] = [
  'indigo',
  'emerald',
  'amber',
  'sky',
  'rose',
  'violet',
];

interface GeneratedCheatItem {
  kind?: string;
  label?: string;
  expression?: string;
  note?: string;
  topicTitle?: string;
}

interface GeneratedNotesPayload {
  oneLineOverview: string;
  quickFormulaBox?: string[];
  cheatSheet?: GeneratedCheatItem[];
  topics: Array<{
    moduleLabel?: string;
    title: string;
    summary: string;
    analogy?: string;
    flowSteps?: string[];
    diagramMermaid?: string;
    mindMapBranches?: MindMapBranch[];
    codeExample?: CodeWalkthrough;
    timestampRange?: string;
    keyPoints: string[];
    definitionsOrFormulas?: string[];
    examTrap?: string;
    examScoreTip?: string;
    memoryHook?: string;
    sourceExcerpt?: string;
  }>;
}

interface GeneratedQuizPayload {
  questions: Array<{
    topicId?: string;
    topicTitle?: string;
    moduleLabel?: string;
    type?: 'mcq' | 'short';
    question: string;
    options?: string[];
    correctIndex?: number;
    modelAnswer: string;
    noteExcerpt: string;
    whyItMatters?: string;
  }>;
}

function extractGeminiText(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const obj = data as {
    output_text?: string;
    outputs?: Array<{ type?: string; text?: string }>;
    steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
  };
  if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text;
  }
  if (Array.isArray(obj.steps)) {
    const parts: string[] = [];
    for (const step of obj.steps) {
      if (step.type === 'model_output' && Array.isArray(step.content)) {
        for (const item of step.content) {
          if (item.type === 'text' && typeof item.text === 'string') {
            parts.push(item.text);
          }
        }
      }
    }
    const joined = parts.join('\n').trim();
    if (joined) return joined;
  }
  if (Array.isArray(obj.outputs)) {
    const text = obj.outputs
      .filter((o) => typeof o?.text === 'string')
      .map((o) => o.text!)
      .join('\n')
      .trim();
    if (text) return text;
  }
  return '';
}

interface GeminiCallResult {
  text: string | null;
  modelUsed?: string;
  error?: string;
}

const GEMINI_FALLBACK_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite'];

function normalizeApiKey(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^['"]+|['"]+$/g, '').trim();
}

async function parseGoogleErrorMessage(res: Response, apiKey: string): Promise<string> {
  try {
    const rawText = await res.text();
    let msg = rawText;
    try {
      const parsed = JSON.parse(rawText) as
        | { error?: { message?: string } }
        | Array<{ error?: { message?: string } }>;
      const errObj = Array.isArray(parsed) ? parsed[0] : parsed;
      if (errObj?.error?.message) {
        msg = errObj.error.message;
      }
    } catch {
      // keep rawText
    }
    const safe = msg
      .replaceAll(apiKey, '[REDACTED]')
      .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220);
    return safe || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

async function callGemini(
  env: WorkerEnv,
  prompt: string,
  youtubeUrl?: string,
  jsonMode = true,
  apiKeyOverride?: string,
): Promise<GeminiCallResult> {
  const apiKey = normalizeApiKey(apiKeyOverride) || normalizeApiKey(env.GEMINI_API_KEY);
  if (!apiKey) return { text: null };

  // Fail fast to backup engine (Workers AI / local fallback) when Gemini circuit is open
  if (isCircuitOpen('gemini')) {
    logInfo('gemini_circuit_open_skip', { byok: Boolean(apiKeyOverride) });
    return { text: null, error: 'Gemini temporarily paused after repeated errors — using backup engine.' };
  }

  const primaryModel = env.GEMINI_MODEL || 'gemini-4-hydrogen';
  const candidateModels = Array.from(new Set([primaryModel, ...GEMINI_FALLBACK_MODELS]));

  const input: Array<Record<string, unknown>> = [{ type: 'text', text: prompt }];
  if (youtubeUrl) {
    input.push({ type: 'video', uri: youtubeUrl });
  }

  let lastError = 'Could not reach Gemini API';
  let sawUpstreamFailure = false;

  for (const model of candidateModels) {
    const body: Record<string, unknown> = {
      model,
      input,
      generation_config: {
        temperature: 0.35,
        max_output_tokens: 8192,
      },
    };

    if (jsonMode) {
      body.response_format = {
        type: 'text',
        mime_type: 'application/json',
      };
    }

    try {
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS.gemini),
      });

      if (!res.ok) {
        const googleMsg = await parseGoogleErrorMessage(res, apiKey);
        logError('gemini_api_error', new Error(`HTTP ${res.status}: ${googleMsg}`), {
          model,
          byok: Boolean(apiKeyOverride),
        });

        const isExplicitAuthError =
          res.status === 401 ||
          res.status === 403 ||
          /api[_ ]key.*(invalid|not valid|expired|revoked)/i.test(googleMsg);

        if (isExplicitAuthError) {
          // Do not trip the shared circuit breaker on a single invalid BYOK key
          return { text: null, error: googleMsg };
        }

        lastError =
          res.status === 429
            ? `Quota/rate limit reached (${googleMsg})`
            : res.status === 503
              ? 'Gemini is temporarily busy (HTTP 503)'
              : `HTTP ${res.status}: ${googleMsg}`;

        // Retry with the next fallback model on 404 / 429 / 503 / 5xx
        if (res.status === 429 || res.status >= 500) {
          sawUpstreamFailure = true;
        }
        if (res.status === 404 || res.status === 429 || res.status >= 500) {
          continue;
        }
        return { text: null, error: lastError };
      }

      const data = await res.json();
      const text = extractGeminiText(data);
      if (text) {
        recordCircuitSuccess('gemini');
        logInfo('gemini_success', { model, chars: text.length, byok: Boolean(apiKeyOverride) });
        return { text, modelUsed: model };
      }
      lastError = 'Gemini returned an empty response';
      sawUpstreamFailure = true;
    } catch (err) {
      sawUpstreamFailure = true;
      logError('gemini_fetch_failed', err, { model, byok: Boolean(apiKeyOverride) });
      lastError =
        err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
          ? 'Gemini request timed out'
          : 'Could not reach Gemini API';
    }
  }

  if (sawUpstreamFailure) {
    recordCircuitFailure('gemini');
  }

  return { text: null, error: lastError };
}

export async function testGeminiApiKey(
  env: WorkerEnv,
  apiKey: string,
): Promise<{ ok: boolean; model: string; message: string }> {
  const defaultModel = env.GEMINI_MODEL || 'gemini-4-hydrogen';
  const trimmed = normalizeApiKey(apiKey);
  if (!trimmed || trimmed.length < 16) {
    return { ok: false, model: defaultModel, message: 'Please paste a valid Gemini API key.' };
  }

  // First verify the key itself via the lightweight models list endpoint (zero tokens, immune to 503 overload!)
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      headers: { 'x-goog-api-key': trimmed },
      signal: AbortSignal.timeout(TIMEOUT_MS.geminiTest),
    });

    if (!res.ok) {
      const googleMsg = await parseGoogleErrorMessage(res, trimmed);
      logError('gemini_key_test_failed', new Error(`HTTP ${res.status}: ${googleMsg}`), {
        byok: true,
      });
      return { ok: false, model: defaultModel, message: `HTTP ${res.status}: ${googleMsg}` };
    }

    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    const names = (data.models ?? []).map((m) => (m.name || '').replace(/^models\//, ''));
    const preferred = [defaultModel, ...GEMINI_FALLBACK_MODELS];
    const matched = preferred.find((m) => names.includes(m)) || names[0] || defaultModel;

    logInfo('gemini_key_test_ok', { matched, totalModels: names.length });
    return {
      ok: true,
      model: matched,
      message: `Key is valid! Ready with ${matched} (${names.length} models available).`,
    };
  } catch (err) {
    logError('gemini_key_test_fetch_failed', err, { byok: true });
    return { ok: false, model: defaultModel, message: 'Could not reach Google Gemini API.' };
  }
}

async function callWorkersAI(
  env: WorkerEnv,
  systemPrompt: string,
  userPrompt: string,
  options?: { maxTokens?: number; temperature?: number },
): Promise<string | null> {
  if (!env.AI) return null;
  const model = (env.WORKERS_AI_MODEL ||
    '@cf/meta/llama-3.3-70b-instruct-fp8-fast') as Parameters<Ai['run']>[0];

  try {
    const response = (await env.AI.run(model, {
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: options?.temperature ?? 0.25,
      max_tokens: options?.maxTokens ?? 4096,
      response_format: { type: 'json_object' },
    })) as { response?: string | Record<string, unknown> };

    if (typeof response?.response === 'string') {
      logInfo('workers_ai_success', { model: String(model), chars: response.response.length });
      return response.response;
    }
    if (response?.response && typeof response.response === 'object') {
      return JSON.stringify(response.response);
    }
  } catch (err) {
    logError('workers_ai_failed', err, { model: String(model) });
  }
  return null;
}

const ANALOGY_LIBRARY: Array<{ match: RegExp; analogy: string; flow: string[]; scoreTip: string }> = [
  {
    match: /deadlock|coffman|banker/i,
    analogy: 'Think of a 4-way traffic jam where every car waits for the car ahead to move, so nobody moves at all.',
    flow: ['Request resource', 'Wait in cycle', 'Check safe state (Banker)'],
    scoreTip: 'List all 4 Coffman conditions verbatim and sketch a small circular Resource Allocation Graph.',
  },
  {
    match: /round robin|scheduling|sjf|fcfs|cpu/i,
    analogy: 'Think of a café taking orders: Round Robin gives each customer 2 minutes at a time so nobody gets stuck waiting forever.',
    flow: ['Ready queue', 'Pick by rule / quantum', 'Update waiting & TAT'],
    scoreTip: 'Always draw the Gantt chart first — examiners award half the marks for a clean timeline.',
  },
  {
    match: /paging|virtual memory|lru|fifo|frame|fragmentation/i,
    analogy: 'Think of cutting a textbook into equal-sized sticky notes and slipping them into any empty folder slots — no wasted gaps.',
    flow: ['Split logical pages', 'Map via page table', 'Replace oldest/LRU on fault'],
    scoreTip: 'Show the frame table step-by-step and circle every page fault (F) vs hit (H).',
  },
  {
    match: /semaphore|critical section|peterson|mutex|synchronization/i,
    analogy: 'Think of a single-key washroom: whoever grabs the key locks the door so two people never collide inside.',
    flow: ['wait(S) / acquire', 'Run critical section', 'signal(S) / release'],
    scoreTip: 'Always state the 3 requirements: Mutual Exclusion, Progress, and Bounded Waiting.',
  },
  {
    match: /system call|kernel|dual mode|user mode/i,
    analogy: 'Think of a bank teller window: you cannot walk into the vault directly — you hand a request slip (system call) to the teller (kernel).',
    flow: ['User app calls API', 'Trap to kernel mode', 'OS executes & returns'],
    scoreTip: 'Draw the User → Trap → Kernel boundary line and name 2–3 system call categories.',
  },
  {
    match: /stack|postfix|infix|recursion|tower of hanoi/i,
    analogy: 'Think of a stack of cafeteria plates: the last plate placed on top is always the first one you lift off (LIFO).',
    flow: ['Push onto top', 'Peek / check precedence', 'Pop top first'],
    scoreTip: 'Show a 3-column trace table (Symbol | Stack | Output) for infix-to-postfix questions.',
  },
  {
    match: /queue|circular queue|deque|priority queue/i,
    analogy: 'Think of a metro ticket line: first person in gets served first (FIFO), and a circular queue reuses freed spots at the front.',
    flow: ['Enqueue at rear', 'Advance modulo N', 'Dequeue from front'],
    scoreTip: 'Write the wrap-around formula: rear = (rear + 1) % MAX.',
  },
  {
    match: /linked list|sll|dll|node|pointer/i,
    analogy: 'Think of a treasure hunt: each clue card holds a value plus the exact address pointing to the next card.',
    flow: ['Allocate new node', 'Link next/prev pointer', 'Update head/tail'],
    scoreTip: 'Draw box-and-arrow diagrams showing pointer changes BEFORE and AFTER deletion.',
  },
  {
    match: /tree|bst|inorder|preorder|postorder|binary search tree/i,
    analogy: 'Think of a family tree sorted by height: smaller values go left, larger values go right — cutting search time dramatically.',
    flow: ['Compare with root', 'Go left (<) or right (>)', 'Insert or traverse'],
    scoreTip: 'Always write the traversal rule clearly (Inorder = LNR, Preorder = NLR, Postorder = LRN).',
  },
  {
    match: /graph|bfs|dfs|hash|collision|probing/i,
    analogy: 'BFS spreads like ripples on a pond (level by level); DFS explores one maze corridor all the way to the wall before backtracking.',
    flow: ['Pick start vertex', 'Queue (BFS) / Stack (DFS)', 'Mark visited & expand'],
    scoreTip: 'Contrast BFS (Queue, shortest path) vs DFS (Stack, recursion/backtracking) in a crisp table.',
  },
  {
    match: /k-map|karnaugh|boolean|mux|multiplexer|decoder|adder/i,
    analogy: 'Think of a K-Map as folding a truth table so neighbors differ by only 1 bit — letting matching 1s cancel variables visually.',
    flow: ['Plot 1s & don’t-cares', 'Group powers of 2', 'Read minimal SOP/POS'],
    scoreTip: 'Highlight wrap-around corner groups clearly and verify every 1 is covered at least once.',
  },
  {
    match: /flip-flop|latch|jk|master-slave|register|counter/i,
    analogy: 'Think of a latch as a live light switch that reacts constantly, while a flip-flop checks the clock pulse before updating once.',
    flow: ['Clock edge arrives', 'Read J/K or D input', 'Update & hold state Q'],
    scoreTip: 'Include the characteristic table alongside a clean logic symbol to grab full marks.',
  },
  {
    match: /dma|interrupt|cache|pipeline|pipelining|addressing mode/i,
    analogy: 'Pipelining is like a car-wash assembly line: while car 1 gets dried, car 2 gets rinsed and car 3 gets soaped simultaneously.',
    flow: ['Fetch instruction', 'Decode & read regs', 'Execute & write back'],
    scoreTip: 'Name all 3 pipeline hazards (Structural, Data, Control) and 1 fix for each.',
  },
  {
    match: /probability|binomial|poisson|normal|markov|anova|chi-square|t-test|z-test/i,
    analogy: 'Hypothesis testing is like a courtroom trial: assume innocent (null hypothesis H0) until sample evidence is too unlikely by chance.',
    flow: ['State H0 and H1', 'Compute test statistic', 'Compare vs critical value'],
    scoreTip: 'Always end numerical answers with a plain-English decision sentence: "Reject / Fail to reject H0."',
  },
  {
    match: /inheritance|polymorphism|interface|abstract|overriding|overloading|dynamic method/i,
    analogy: 'Think of a universal remote button: pressing "Power" works differently on a TV, AC, or speaker — one interface, many behaviors.',
    flow: ['Base reference type', 'Attach subclass object', 'JVM picks override at runtime'],
    scoreTip: 'Pair a 5-line runnable Java snippet with a clear Overloading vs Overriding comparison.',
  },
  {
    match: /exception|try|catch|finally|thread|runnable|synchroniz|wait\(\)|notify/i,
    analogy: 'Think of try-catch as a safety net under a tightrope: if code slips, execution lands safely in catch instead of crashing the whole app.',
    flow: ['Execute try block', 'Catch matching error', 'Always run finally'],
    scoreTip: 'Explicitly mention that finally executes even when an exception is caught — and draw the thread lifecycle.',
  },
];

function sanitizeMermaidOutput(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  let cleaned = raw
    .trim()
    .replace(/^```(?:mermaid)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
  if (!cleaned) return undefined;
  if (!/^(?:flowchart|graph|sequenceDiagram|stateDiagram|stateDiagram-v2|classDiagram)\b/i.test(cleaned)) {
    return undefined;
  }
  if (cleaned.length > 1400) return undefined;
  return cleaned;
}

function escMmd(text: string, maxLen = 30): string {
  const clean = text.replace(/["`<>[\]{}]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1).trim()}…` : clean;
}

const DIAGRAM_CODE_LIBRARY: Array<{
  match: RegExp;
  mermaid: string;
  codeExample?: CodeWalkthrough;
}> = [
  {
    match: /deadlock|coffman|banker/i,
    mermaid: `flowchart LR
  A["P1 requests R2"] --> B["Holds R1"]
  B --> C["P2 holds R2"]
  C --> D["Waits for R1"]
  D -->|"Cycle = Deadlock"| A
  E["Banker Check"] --> F{"Need <= Work?"}
  F -->|"Yes"| G["Safe State"]
  F -->|"No"| H["Wait"]`,
  },
  {
    match: /round robin|scheduling|sjf|fcfs|cpu scheduling/i,
    mermaid: `flowchart LR
  A["Arrival Queue"] --> B["Scheduler Pick"]
  B --> C["CPU Execute (q ms)"]
  C --> D{"Finished?"}
  D -->|"No"| A
  D -->|"Yes"| E["Compute TAT & WT"]`,
  },
  {
    match: /paging|virtual memory|lru|fifo|page fault|frame/i,
    mermaid: `flowchart LR
  A["Logical Addr (p, d)"] --> B["Page Table Lookup"]
  B --> C{"In RAM Frame?"}
  C -->|"Hit"| D["Physical Addr (f, d)"]
  C -->|"Page Fault"| E["Load Page / Evict LRU"]
  E --> B`,
  },
  {
    match: /semaphore|critical section|peterson|mutex|synchronization/i,
    mermaid: `flowchart TD
  A["Entry: wait(S) / acquire lock"] --> B{"S > 0?"}
  B -->|"No"| C["Block / Wait Queue"]
  C --> B
  B -->|"Yes"| D["Critical Section (1 process)"]
  D --> E["Exit: signal(S) / release"]`,
  },
  {
    match: /system call|kernel|dual mode|user mode/i,
    mermaid: `flowchart LR
  A["User Mode App"] -->|"System Call"| B["Trap / Interrupt (mode=0)"]
  B --> C["Kernel Mode Service"]
  C -->|"Return (mode=1)"| A`,
  },
  {
    match: /stack|postfix|infix|lifo|tower of hanoi/i,
    mermaid: `flowchart TD
  A["push(x)"] --> B["top++ ; arr[top] = x"]
  B --> C["LIFO Top Pointer"]
  C --> D["pop() returns arr[top]"]
  D --> E["top-- (Check empty!)"]`,
    codeExample: {
      language: 'java',
      title: 'Array Stack (LIFO) — push & pop',
      code: `class Stack {
  int[] arr = new int[4];
  int top = -1;

  void push(int x) {
    if (top == arr.length - 1) return; // Overflow
    arr[++top] = x;
  }

  int pop() {
    if (top == -1) return -1;          // Underflow
    return arr[top--];
  }
}`,
      timeComplexity: 'O(1) push / pop',
      spaceComplexity: 'O(n)',
      dryRun: [
        'Start: arr=[_, _, _, _], top = -1 (empty)',
        'push(10): top becomes 0 → arr[0] = 10',
        'push(25): top becomes 1 → arr[1] = 25',
        'pop(): returns arr[1] (25), then top becomes 0',
        'pop(): returns arr[0] (10), then top becomes -1 (empty)',
      ],
      commonBug: 'Confusing arr[++top] (increment first) with arr[top++] — causing ArrayIndexOutOfBoundsException at index -1.',
    },
  },
  {
    match: /circular queue|queue|deque|priority queue/i,
    mermaid: `flowchart LR
  A["front = 0"] --> B["slot 1"]
  B --> C["rear = 2"]
  C --> D["slot 3"]
  D -->|"(rear+1) % N"| A`,
    codeExample: {
      language: 'java',
      title: 'Circular Queue — wrap-around enqueue',
      code: `class CircularQueue {
  int[] q;
  int front = 0, rear = 0, count = 0;

  CircularQueue(int size) { q = new int[size]; }

  boolean enqueue(int x) {
    if (count == q.length) return false; // Full
    q[rear] = x;
    rear = (rear + 1) % q.length;
    count++;
    return true;
  }
}`,
      timeComplexity: 'O(1) enqueue / dequeue',
      spaceComplexity: 'O(n)',
      dryRun: [
        'Size=3: q=[_, _, _], front=0, rear=0, count=0',
        'enqueue(10): q[0]=10, rear=(0+1)%3=1, count=1',
        'enqueue(20): q[1]=20, rear=(1+1)%3=2, count=2',
        'enqueue(30): q[2]=30, rear=(2+1)%3=0 (wrapped!), count=3',
        'enqueue(40): count == 3 → returns false (Queue Full)',
      ],
      commonBug: 'Forgetting % q.length when advancing rear or front — wasting freed slots at the start of the array.',
    },
  },
  {
    match: /linked list|sll|dll|node|pointer/i,
    mermaid: `flowchart LR
  H["head"] --> N1["10 | next"]
  N1 --> N2["20 | next"]
  N2 --> N3["30 | null"]`,
    codeExample: {
      language: 'java',
      title: 'Singly Linked List — insert at front',
      code: `class Node {
  int data;
  Node next;
  Node(int data) { this.data = data; }
}

Node insertFront(Node head, int val) {
  Node fresh = new Node(val);
  fresh.next = head; // 1. Point new node to old head FIRST
  return fresh;      // 2. New head is fresh
}`,
      timeComplexity: 'O(1) insertFront · O(n) search',
      spaceComplexity: 'O(1) extra',
      dryRun: [
        'Before: head → [20 | next] → [30 | null]',
        'Allocate fresh = [10 | null]',
        'Set fresh.next = head → [10] → [20] → [30] → null',
        'Return fresh as new head (no old node lost!)',
      ],
      commonBug: 'Updating head = fresh BEFORE fresh.next = head — permanently leaking the entire rest of the list.',
    },
  },
  {
    match: /binary search tree|\bbst\b|tree|inorder|preorder|postorder/i,
    mermaid: `flowchart TD
  R["Root (50)"] --> L["Left < 50 (30)"]
  R --> RG["Right > 50 (70)"]
  L --> LL["20"]
  L --> LR["40"]
  RG --> RL["60"]
  RG --> RR["80"]`,
    codeExample: {
      language: 'java',
      title: 'BST Inorder Traversal (sorted output)',
      code: `void inorder(Node root) {
  if (root == null) return;   // Base case
  inorder(root.left);         // L
  System.out.print(root.val + " "); // N
  inorder(root.right);        // R
}`,
      timeComplexity: 'O(n) traversal · O(h) search',
      spaceComplexity: 'O(h) call stack',
      dryRun: [
        'Tree: 50(L:30, R:70). Call inorder(50) → goes left to 30',
        'inorder(30) → left null → prints 30 → right null',
        'Back at 50 → prints 50 → goes right to 70',
        'inorder(70) → prints 70. Final output: 30 50 70 (sorted!)',
      ],
      commonBug: 'Omitting if (root == null) return; → causes NullPointerException on every leaf child.',
    },
  },
  {
    match: /graph|bfs|dfs|hash|collision|probing/i,
    mermaid: `flowchart LR
  S["Start Node"] --> Q["BFS: Queue (level-by-level)"]
  S --> ST["DFS: Stack / Recursion (deep first)"]
  Q --> V["Mark visited[]"]
  ST --> V`,
    codeExample: {
      language: 'java',
      title: 'BFS Shortest-Level Graph Traversal',
      code: `void bfs(int start, List<List<Integer>> adj, int n) {
  boolean[] vis = new boolean[n];
  Queue<Integer> q = new LinkedList<>();
  vis[start] = true;
  q.add(start);
  while (!q.isEmpty()) {
    int u = q.poll();
    for (int v : adj.get(u)) {
      if (!vis[v]) { vis[v] = true; q.add(v); }
    }
  }
}`,
      timeComplexity: 'O(V + E)',
      spaceComplexity: 'O(V)',
      dryRun: [
        'Graph 0→[1,2], 1→[3]. Mark vis[0]=true, q=[0]',
        'Pop u=0 → visit neighbors 1,2 → vis[1]=vis[2]=true, q=[1,2]',
        'Pop u=1 → visit neighbor 3 → vis[3]=true, q=[2,3]',
        'Pop u=2, then u=3 → queue empty. Order: 0, 1, 2, 3',
      ],
      commonBug: 'Marking vis[v] = true when popping instead of pushing — adding duplicate vertices into the queue.',
    },
  },
  {
    match: /inheritance|polymorphism|interface|abstract|overriding|overloading|dynamic method/i,
    mermaid: `classDiagram
  class Shape {
    +draw()
  }
  class Circle {
    +draw()
  }
  class Square {
    +draw()
  }
  Shape <|-- Circle
  Shape <|-- Square`,
    codeExample: {
      language: 'java',
      title: 'Runtime Polymorphism (Dynamic Dispatch)',
      code: `class Shape {
  void draw() { System.out.println("Shape"); }
}
class Circle extends Shape {
  @Override
  void draw() { System.out.println("Circle"); }
}
// Parent ref → Child object
Shape s = new Circle();
s.draw(); // Calls Circle.draw() at RUNTIME`,
      timeComplexity: 'O(1) vtable dispatch',
      spaceComplexity: 'O(1)',
      dryRun: [
        'Compile-time type of s is Shape (checks draw() exists in Shape)',
        'Heap allocates a Circle object, assigns address to s',
        'JVM checks actual object type at runtime → Circle',
        'Executes Circle.draw() → prints "Circle"',
      ],
      commonBug: 'Trying to mark a static or private method as overridden — static methods bind at compile time (method hiding).',
    },
  },
  {
    match: /exception|try|catch|finally|thread|runnable|synchroniz|wait\(\)|notify/i,
    mermaid: `stateDiagram-v2
  [*] --> New
  New --> Runnable: start()
  Runnable --> Running: scheduler
  Running --> Blocked: wait() / sleep()
  Blocked --> Runnable: notify()
  Running --> Terminated: finish`,
    codeExample: {
      language: 'java',
      title: 'Exception Handling — try / catch / finally',
      code: `try {
  int x = 10 / 0;            // Throws ArithmeticException
  System.out.println("skip");
} catch (ArithmeticException e) {
  System.out.println("Cannot divide by 0");
} finally {
  System.out.println("Always runs!");
}`,
      timeComplexity: 'O(1) normal path',
      spaceComplexity: 'O(1)',
      dryRun: [
        'Enter try → 10 / 0 throws ArithmeticException',
        'Line "skip" is jumped over immediately',
        'Matches catch(ArithmeticException) → prints "Cannot divide by 0"',
        'finally executes unconditionally → prints "Always runs!"',
      ],
      commonBug: 'Putting general catch(Exception e) BEFORE specific catch(ArithmeticException e) — causes compile error.',
    },
  },
  {
    match: /k-map|karnaugh|boolean|mux|multiplexer|decoder|adder/i,
    mermaid: `flowchart LR
  A["Truth Table / Minterms"] --> B["Plot 1s & Don't-Cares (Gray code)"]
  B --> C["Group 8 / 4 / 2 adjacent cells"]
  C --> D["Drop changing vars"]
  D --> E["Minimal SOP / POS"]`,
  },
  {
    match: /flip-flop|latch|jk|master-slave|register|counter/i,
    mermaid: `flowchart LR
  A["Inputs (J, K / D)"] --> B["Clock Edge Trigger"]
  B --> C["Update State Q(t+1)"]
  C --> D["Hold Q until next edge"]
  D -->|"Feedback"| B`,
  },
  {
    match: /probability|binomial|poisson|normal|markov|anova|chi-square|t-test|z-test/i,
    mermaid: `flowchart LR
  A["State H0 & H1"] --> B["Choose Test / Distribution"]
  B --> C["Compute Statistic z / t / χ²"]
  C --> D{"Compare vs Critical"}
  D -->|"|stat| > crit"| E["Reject H0"]
  D -->|"|stat| <= crit"| F["Fail to Reject H0"]`,
  },
];

function buildAutoMermaid(
  title: string,
  flowSteps?: string[],
  keyPoints?: string[],
): string {
  const steps =
    flowSteps && flowSteps.length >= 2
      ? flowSteps.slice(0, 4)
      : keyPoints && keyPoints.length >= 2
        ? keyPoints.slice(0, 3)
        : ['Input / Concept', 'Core Rule', 'Exam Outcome'];

  const lines = ['flowchart LR'];
  lines.push(`  T["${escMmd(title, 26)}"]`);
  steps.forEach((step, idx) => {
    const nodeId = `S${idx + 1}`;
    lines.push(`  ${nodeId}["${escMmd(step, 28)}"]`);
    if (idx === 0) {
      lines.push(`  T --> ${nodeId}`);
    } else {
      lines.push(`  S${idx} --> ${nodeId}`);
    }
  });
  return lines.join('\n');
}

function buildAutoMindMapBranches(topic: {
  title: string;
  summary: string;
  flowSteps?: string[];
  keyPoints: string[];
  definitionsOrFormulas: string[];
  examTrap?: string;
  examScoreTip?: string;
}): MindMapBranch[] {
  const branches: MindMapBranch[] = [];
  if (topic.flowSteps && topic.flowSteps.length > 0) {
    branches.push({ label: 'Process flow', children: topic.flowSteps.slice(0, 3) });
  }
  if (topic.keyPoints.length > 0) {
    branches.push({ label: 'Key ideas', children: topic.keyPoints.slice(0, 3) });
  }
  if (topic.definitionsOrFormulas.length > 0) {
    branches.push({ label: 'Formulas & rules', children: topic.definitionsOrFormulas.slice(0, 2) });
  }
  if (topic.examScoreTip || topic.examTrap) {
    branches.push({
      label: 'Exam focus',
      children: [topic.examScoreTip, topic.examTrap].filter((x): x is string => Boolean(x)).slice(0, 2),
    });
  }
  return branches.length >= 2
    ? branches.slice(0, 4)
    : [
        { label: 'Core idea', children: [topic.summary || topic.title] },
        { label: 'Details', children: topic.keyPoints.slice(0, 2) },
      ];
}

function findDomainVisual(hay: string): { mermaid?: string; codeExample?: CodeWalkthrough } {
  const hit = DIAGRAM_CODE_LIBRARY.find((entry) => entry.match.test(hay));
  return hit ? { mermaid: hit.mermaid, codeExample: hit.codeExample } : {};
}

function enrichLocalTopic(chunk: string, title: string, keywords: string[]) {
  const hay = `${title} ${chunk}`;
  const found = ANALOGY_LIBRARY.find((entry) => entry.match.test(hay));
  if (found) return found;

  const k0 = keywords[0] || 'input';
  const k1 = keywords[1] || 'core rule';
  const k2 = keywords[2] || 'output';
  return {
    analogy: `Think of "${title}" as a simple cause-and-effect machine: feed in ${k0}, apply ${k1}, and get a predictable result.`,
    flow: [`Start with ${k0}`, `Apply ${k1}`, `Verify ${k2}`],
    scoreTip: 'Write a 1-line exact definition first, add 3 crisp bullet points or a mini diagram, then finish with one concrete example.',
  };
}

const FORMULA_SIGNAL_REGEX =
  /[=→∝∑∫√≤≥≠≈×÷]|O\([^)]+\)|P\([^)]+\)|Var\(|E\[|\b(?:is defined as|means|refers to|formula|equation|theorem|law|condition|complexity|time complexity|space complexity|vs\.?|difference between)\b/i;

const VAGUE_CHEAT_REGEX =
  /^(?:understand|learn|know|study|review|remember to|be aware of|overview of|introduction to|importance of|basics of|fundamentals of|summary of|key concept(?:s)? of|focus on|refer to|see notes|master|explore|familiarize)\b/i;

function isVagueCheatText(text: string): boolean {
  const cleaned = text.trim();
  if (cleaned.length < 16) return true;
  if (VAGUE_CHEAT_REGEX.test(cleaned)) return true;
  if (/\b(?:is (?:very |an? )?important|plays a (?:key|vital|crucial) role|good to know|frequently asked topic|commonly used concept|helps in understanding|need to understand|should know about|must understand)\b/i.test(cleaned)) {
    return true;
  }
  return false;
}

function classifyCheatKind(text: string): CheatSheetItem['kind'] {
  if (/[=∝∑∫√≤≥≠≈]|O\([^)]+\)|P\([^)]+\)|Var\(|E\[|\bmod\b|%|\^/.test(text)) {
    return 'formula';
  }
  if (/\b(?:vs\.?|versus|difference between|whereas|unlike)\b/i.test(text)) {
    return 'comparison';
  }
  if (/\b(?:condition|rule|law|theorem|principle|property|must|only when|break any|never|always)\b/i.test(text)) {
    return 'rule';
  }
  if (/\b(?:is defined as|refers to|means|represents|denotes|is a .* that)\b/i.test(text)) {
    return 'definition';
  }
  return 'takeaway';
}

function normalizeCheatKind(raw?: string, fallbackText = ''): CheatSheetItem['kind'] {
  const k = (raw || '').trim().toLowerCase();
  if (k === 'formula' || k === 'equation') return 'formula';
  if (k === 'definition' || k === 'def') return 'definition';
  if (k === 'rule' || k === 'law' || k === 'condition' || k === 'theorem') return 'rule';
  if (k === 'comparison' || k === 'vs' || k === 'diff') return 'comparison';
  if (k === 'takeaway' || k === 'fact' || k === 'tip') return 'takeaway';
  return classifyCheatKind(fallbackText);
}

function findMatchingTopic(
  hintText: string,
  topics: NoteTopic[],
): NoteTopic | undefined {
  if (topics.length === 0) return undefined;
  const lower = hintText.toLowerCase();
  const exact = topics.find((t) => lower.includes(t.title.toLowerCase()));
  if (exact) return exact;

  const qKeys = new Set(tokenizeKeywords(hintText));
  if (qKeys.size === 0) return undefined;

  let best: NoteTopic | undefined;
  let bestScore = 0;
  for (const t of topics) {
    const tKeys = tokenizeKeywords(`${t.title} ${t.summary} ${t.definitionsOrFormulas.join(' ')}`);
    let hits = 0;
    for (const kw of tKeys) {
      if (qKeys.has(kw)) hits++;
    }
    const score = tKeys.length > 0 ? hits / Math.min(qKeys.size, Math.max(3, tKeys.length)) : 0;
    if (score > bestScore && hits >= 1) {
      bestScore = score;
      best = t;
    }
  }
  return bestScore >= 0.35 ? best : undefined;
}

function splitLabelAndExpression(raw: string): { label: string; expression: string } {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  const colonIdx = cleaned.indexOf(':');
  if (colonIdx >= 3 && colonIdx <= 44) {
    const left = cleaned.slice(0, colonIdx).trim();
    const right = cleaned.slice(colonIdx + 1).trim();
    if (right.length >= 8) {
      return { label: left, expression: right };
    }
  }
  const eqIdx = cleaned.indexOf('=');
  if (eqIdx >= 2 && eqIdx <= 40) {
    return {
      label: cleaned.slice(0, eqIdx).trim(),
      expression: cleaned,
    };
  }
  const kws = tokenizeKeywords(cleaned);
  const label = kws.slice(0, 2).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || 'Key rule';
  return { label, expression: cleaned };
}

function buildStructuredCheatSheet(
  rawCheat: GeneratedCheatItem[] | undefined,
  rawQuickBox: string[] | undefined,
  topics: NoteTopic[],
): { cheatSheet: CheatSheetItem[]; quickFormulaBox: string[] } {
  const items: CheatSheetItem[] = [];
  const seenKeys = new Set<string>();
  const targetMax = Math.min(18, Math.max(8, topics.length + 2));

  const pushItem = (candidate: CheatSheetItem) => {
    const expr = candidate.expression.replace(/\s+/g, ' ').trim();
    const label = candidate.label.replace(/\s+/g, ' ').trim();
    if (!expr || isVagueCheatText(expr) || isVagueCheatText(`${label} ${expr}`)) return;
    const dedupeKey = `${label} ${expr}`.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 42);
    if (!dedupeKey || seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);

    const matched =
      (candidate.topicId ? topics.find((t) => t.id === candidate.topicId) : undefined) ??
      findMatchingTopic(`${label} ${expr} ${candidate.note ?? ''}`, topics);

    items.push({
      kind: candidate.kind,
      label: label.slice(0, 56),
      expression: expr.slice(0, 240),
      note: candidate.note?.replace(/\s+/g, ' ').trim().slice(0, 160) || undefined,
      topicId: matched?.id,
      moduleLabel: matched?.moduleLabel,
    });
  };

  // 1. Accept well-formed AI cheatSheet entries first
  if (Array.isArray(rawCheat)) {
    for (const entry of rawCheat) {
      if (!entry || typeof entry !== 'object') continue;
      const expr = String(entry.expression ?? '').trim();
      const label = String(entry.label ?? '').trim();
      if (!expr) continue;
      const matched = entry.topicTitle
        ? findMatchingTopic(entry.topicTitle, topics)
        : undefined;
      pushItem({
        kind: normalizeCheatKind(entry.kind, `${label}: ${expr}`),
        label: label || splitLabelAndExpression(expr).label,
        expression: expr,
        note: entry.note ? String(entry.note) : undefined,
        topicId: matched?.id,
        moduleLabel: matched?.moduleLabel,
      });
      if (items.length >= targetMax) break;
    }
  }

  // 2. Salvage crisp entries from legacy/fallback quickFormulaBox
  if (items.length < targetMax && Array.isArray(rawQuickBox)) {
    for (const rawLine of rawQuickBox) {
      if (typeof rawLine !== 'string') continue;
      const trimmed = rawLine.trim();
      if (!trimmed || isVagueCheatText(trimmed)) continue;
      const { label, expression } = splitLabelAndExpression(trimmed);
      pushItem({
        kind: classifyCheatKind(trimmed),
        label,
        expression,
      });
      if (items.length >= targetMax) break;
    }
  }

  // 3. Auto-harvest concrete formulas, definitions & rules directly from EVERY topic card
  //    so the box is NEVER vague, thin, or missing high-yield equations!
  for (const topic of topics) {
    if (items.length >= targetMax) break;
    for (const def of topic.definitionsOrFormulas) {
      if (items.length >= targetMax) break;
      const trimmed = def.trim();
      if (!trimmed) continue;
      const { label, expression } = splitLabelAndExpression(trimmed);
      pushItem({
        kind: classifyCheatKind(trimmed),
        label: label === 'Key rule' ? topic.title : label,
        expression,
        note: topic.examTrap && !isVagueCheatText(topic.examTrap) ? `Watch out: ${topic.examTrap}` : undefined,
        topicId: topic.id,
        moduleLabel: topic.moduleLabel,
      });
    }
  }

  // 4. Fill remaining slots with the sharpest concrete key point (preferring equations/rules/numbers)
  if (items.length < Math.min(8, topics.length)) {
    for (const topic of topics) {
      if (items.length >= targetMax) break;
      const bestPoint =
        topic.keyPoints.find((kp) => FORMULA_SIGNAL_REGEX.test(kp)) ??
        topic.keyPoints.find((kp) => kp.length >= 28 && !isVagueCheatText(kp));
      if (!bestPoint) continue;
      pushItem({
        kind: classifyCheatKind(bestPoint),
        label: topic.title,
        expression: bestPoint,
        note: topic.flowSteps?.length ? `Flow: ${topic.flowSteps.join(' → ')}` : undefined,
        topicId: topic.id,
        moduleLabel: topic.moduleLabel,
      });
    }
  }

  // Sort formulas & rules first so exam-critical equations jump straight off the page
  const order: Record<CheatSheetItem['kind'], number> = {
    formula: 0,
    rule: 1,
    comparison: 2,
    definition: 3,
    takeaway: 4,
  };
  items.sort((a, b) => order[a.kind] - order[b.kind]);

  const finalItems = items.slice(0, targetMax);
  const quickFormulaBox = finalItems.map(
    (it) => `${it.label}: ${it.expression}${it.note ? ` — ${it.note}` : ''}`,
  );

  return { cheatSheet: finalItems, quickFormulaBox };
}

function extractFormulaClauses(text: string, limit = 4): string[] {
  const candidates = text
    .split(/(?:\n|;\s+|(?<=[.!?])\s+)/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 16 && s.length <= 180 && FORMULA_SIGNAL_REGEX.test(s) && !isVagueCheatText(s));

  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of candidates) {
    const key = c.toLowerCase().slice(0, 48);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}

function buildSingleLocalTopic(
  chunk: string,
  idx: number,
  moduleLabel: string,
  forcedHeading: string | undefined,
  studyLevel: StudyLevel,
): GeneratedNotesPayload['topics'][number] {
  const maxBullets = studyLevel === 'cram' ? 3 : studyLevel === 'zero' ? 4 : 4;
  const maxBulletLen = studyLevel === 'cram' ? 130 : studyLevel === 'zero' ? 210 : 175;

  const sentences = chunk
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 15 && !isBoilerplateChunk(s));

  // Also capture semicolon-separated syllabus items so dense syllabus modules list every subtopic!
  const semiSubtopics = chunk
    .split(/;\s+/)
    .map((s) => s.replace(/^(?:module|unit|chapter)\s*[-:#]?\s*\d+\s*[:.\-–—]?\s*/i, '').replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 6 && s.length <= 140 && !isBoilerplateChunk(s));

  const headingCandidate =
    forcedHeading ||
    chunk.match(
      /^(?:module|unit|chapter)\s*[-:#]?\s*(?:\d+|IX|IV|VI{0,3}|I{1,3}|X)\s*[:.\-–—]\s*([A-Za-z][A-Za-z0-9\s,&/-]{3,72}?)(?=[.;\n]|$)/i,
    )?.[1];

  const keywords = tokenizeKeywords(chunk);
  const topWord = keywords[0]
    ? keywords[0].charAt(0).toUpperCase() + keywords[0].slice(1)
    : `Concept ${idx + 1}`;
  const secondWord = keywords[1]
    ? keywords[1].charAt(0).toUpperCase() + keywords[1].slice(1)
    : '';
  const rawHeading = headingCandidate?.replace(/[.,;]+$/, '').trim();
  const topicTitle =
    rawHeading && rawHeading.length >= 3 && !/^(module|unit|chapter)\s*\d*$/i.test(rawHeading)
      ? rawHeading
      : `${topWord}${secondWord ? ` & ${secondWord}` : ''}`;

  const formulaCandidates = extractFormulaClauses(chunk, 3);
  const enrichment = enrichLocalTopic(chunk, topicTitle, keywords);
  const domainVisual = findDomainVisual(`${topicTitle} ${chunk}`);

  // Detect YouTube transcript timestamp range marker `[mm:ss → mm:ss]` if present
  const tsMatch = chunk.match(/\[((?:\d{1,2}:)?\d{1,2}:\d{2}\s*→\s*(?:\d{1,2}:)?\d{1,2}:\d{2})\]/);

  // Use hybrid BM25 + TextRank to pick the sharpest, most exam-relevant sentences instead of dumb slicing!
  const rankedSentences =
    sentences.length >= 3
      ? rankSentencesBM25TextRank(chunk, semiSubtopics.length >= 4 && sentences.length < 3 ? 6 : maxBullets, [topicTitle, ...keywords.slice(0, 5)])
      : [];

  const bulletPool =
    rankedSentences.length >= 2
      ? rankedSentences
      : sentences.length >= 2
        ? sentences
        : semiSubtopics.length >= 2
          ? semiSubtopics
          : [chunk.trim()];

  const keyPoints = clamp(
    bulletPool.map((s) => s.replace(/^\[\d+:\d+(?::\d+)?\s*→\s*\d+:\d+(?::\d+)?\]\s*/, '').slice(0, maxBulletLen)),
    semiSubtopics.length >= 4 && sentences.length < 3 ? 6 : maxBullets,
  );
  const definitionsOrFormulas = clamp(
    formulaCandidates.map((s) => s.slice(0, 175)),
    2,
  );
  const summaryText = (rankedSentences[0] ?? sentences[0] ?? semiSubtopics[0] ?? chunk.slice(0, maxBulletLen))
    .replace(/^\[\d+:\d+(?::\d+)?\s*→\s*\d+:\d+(?::\d+)?\]\s*/, '')
    .slice(0, studyLevel === 'cram' ? 160 : 240);

  return {
    moduleLabel,
    title: topicTitle,
    summary: summaryText,
    analogy: enrichment.analogy,
    flowSteps: enrichment.flow,
    diagramMermaid: domainVisual.mermaid ?? buildAutoMermaid(topicTitle, enrichment.flow, keyPoints),
    mindMapBranches: buildAutoMindMapBranches({
      title: topicTitle,
      summary: summaryText,
      flowSteps: enrichment.flow,
      keyPoints,
      definitionsOrFormulas,
      examTrap: 'State the exact condition/rule and when it breaks.',
      examScoreTip: enrichment.scoreTip,
    }),
    codeExample: resolveAccurateCodeWalkthrough({
      sourceChunk: chunk,
      topicHay: `${topicTitle} ${chunk}`,
      allowFallbackTemplate: Boolean(domainVisual.codeExample) || /\b(?:binary search|stack|queue|linked list|bst|tree|bfs|dfs|graph|hash|inheritance|polymorphism|exception|thread)\b/i.test(`${topicTitle} ${chunk}`),
    }),
    timestampRange: tsMatch?.[1],
    keyPoints,
    definitionsOrFormulas,
    examTrap:
      studyLevel === 'cram'
        ? 'State the exact formula, condition, or keyword first — skip filler intros.'
        : 'Don’t just name the concept — state the exact condition/rule and when it breaks.',
    examScoreTip: enrichment.scoreTip,
    memoryHook: `"${topWord}${secondWord ? ` → ${secondWord}` : ''}"`,
    sourceExcerpt: chunk.slice(0, 420),
  };
}

function buildNotesLocalFallback(
  text: string,
  title: string,
  moduleScope: string,
  studyLevel: StudyLevel,
  outlineOverride?: SourceOutlineSection[],
): GeneratedNotesPayload {
  const cleaned = stripSyllabusBoilerplate(text).replace(/\r/g, '\n').trim();
  const outline = outlineOverride && outlineOverride.length > 0 ? outlineOverride : extractSourceOutline(cleaned);

  let topics: GeneratedNotesPayload['topics'] = [];

  if (outline.length >= 2) {
    // Guarantee at least 1 card per detected Module/Unit/Chapter/Section — ZERO skipped sections!
    topics = outline.slice(0, 24).map((sec, idx) =>
      buildSingleLocalTopic(
        sec.chunkText,
        idx,
        moduleScope && moduleScope !== 'all' ? `${sec.label} · Scope ${moduleScope}` : sec.label,
        sec.heading,
        studyLevel,
      ),
    );
  } else {
    const paragraphs = cleaned
      .split(/\n{2,}/)
      .map((p) => p.replace(/[ \t]+/g, ' ').trim())
      .filter((p) => p.length > 35 && !isBoilerplateChunk(p));

    const maxCards = Math.min(20, studyLevel === 'cram' ? 10 : studyLevel === 'zero' ? 16 : 12);
    const chunks: string[] = [];

    if (paragraphs.length >= 3) {
      const targetGroups = Math.min(maxCards, Math.max(4, Math.ceil(paragraphs.length / 2)));
      const groupSize = Math.max(1, Math.ceil(paragraphs.length / targetGroups));
      for (let i = 0; i < paragraphs.length; i += groupSize) {
        chunks.push(paragraphs.slice(i, i + groupSize).join('\n'));
      }
    } else {
      const sentences = cleaned
        .split(/(?<=[.!?])\s+/)
        .filter((s) => s.length > 20 && !isBoilerplateChunk(s));
      const size = Math.max(2, Math.ceil(sentences.length / Math.max(4, Math.min(maxCards, 8))));
      for (let i = 0; i < sentences.length; i += size) {
        chunks.push(sentences.slice(i, i + size).join(' '));
      }
    }

    const usableChunks = chunks.filter((c) => !isBoilerplateChunk(c)).slice(0, maxCards);
    topics = (usableChunks.length > 0 ? usableChunks : [cleaned.slice(0, 1200)]).map((chunk, idx) =>
      buildSingleLocalTopic(
        chunk,
        idx,
        moduleScope && moduleScope !== 'all' ? `Scope ${moduleScope} · Part ${idx + 1}` : `Topic ${idx + 1}`,
        undefined,
        studyLevel,
      ),
    );
  }

  // Extract concrete formula/rule lines across the FULL cleaned text (works on single-line AND multiline PDFs!)
  const extractedFormulas = extractFormulaClauses(cleaned, 10);
  const cheatSheet: GeneratedCheatItem[] = extractedFormulas.map((expr) => {
    const { label, expression } = splitLabelAndExpression(expr);
    return {
      kind: classifyCheatKind(expr),
      label,
      expression,
    };
  });

  const modeTag =
    studyLevel === 'zero'
      ? 'built from scratch'
      : studyLevel === 'cram'
        ? 'last-night cram'
        : 'balanced exam depth';

  return {
    oneLineOverview: `Study sheet distilled from "${title}" (${modeTag}) — ${topics.length} topic cards covering all detected sections with analogies, step flows, and concrete exam formulas.`,
    quickFormulaBox: extractedFormulas.slice(0, 8),
    cheatSheet,
    topics,
  };
}

function findMissingSubtopics(
  section: SourceOutlineSection,
  topics: GeneratedNotesPayload['topics'],
): string[] {
  if (section.subtopics.length < 2) return [];
  const allBodyKeys = new Set(
    tokenizeKeywords(
      topics
        .map(
          (t) =>
            `${t.title} ${t.summary} ${(t.keyPoints || []).join(' ')} ${(t.definitionsOrFormulas || []).join(' ')} ${t.sourceExcerpt || ''}`,
        )
        .join(' '),
    ),
  );
  const missing: string[] = [];
  for (const sub of section.subtopics) {
    const subKeys = tokenizeKeywords(sub);
    if (subKeys.length === 0) continue;
    const hits = subKeys.filter((kw) => allBodyKeys.has(kw)).length;
    const ratio = hits / subKeys.length;
    if (hits === 0 || (subKeys.length >= 3 && ratio < 0.5)) {
      missing.push(sub);
    }
  }
  return missing;
}

function isSectionCovered(
  section: SourceOutlineSection,
  topics: GeneratedNotesPayload['topics'],
): boolean {
  const secLabelNorm = section.label.toLowerCase().replace(/[^a-z0-9]/g, '');
  const secHeadingKeys = tokenizeKeywords(section.heading);
  const secAllKeys = new Set(section.keywords);

  const labelMatches = topics.filter((t) => {
    const tLabelNorm = (t.moduleLabel || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return Boolean(secLabelNorm && tLabelNorm && (tLabelNorm === secLabelNorm || tLabelNorm.includes(secLabelNorm)));
  });

  // Require real content overlap AND don't let one tiny card mask skipped subtopics inside a module
  if (labelMatches.length > 0) {
    const labelBodyKeys = new Set(
      tokenizeKeywords(
        labelMatches
          .map(
            (t) =>
              `${t.title} ${t.summary} ${(t.keyPoints || []).join(' ')} ${t.sourceExcerpt || ''}`,
          )
          .join(' '),
      ),
    );
    let overlap = 0;
    for (const kw of secAllKeys) if (labelBodyKeys.has(kw)) overlap++;
    const missingSubs = findMissingSubtopics(section, labelMatches);
    if ((secAllKeys.size === 0 || overlap >= 1) && missingSubs.length === 0) {
      return true;
    }
  }

  // Heading keyword overlap (only if no significant subtopics are missing across the sheet)
  for (const t of topics) {
    const tTitleKeys = tokenizeKeywords(t.title);
    const tBodyKeys = new Set(
      tokenizeKeywords(
        `${t.title} ${t.summary} ${(t.keyPoints || []).join(' ')} ${t.sourceExcerpt || ''}`,
      ),
    );

    if (secHeadingKeys.length > 0) {
      let headingHits = 0;
      for (const kw of secHeadingKeys) {
        if (tTitleKeys.includes(kw) || tBodyKeys.has(kw)) headingHits++;
      }
      if (headingHits / secHeadingKeys.length >= 0.5 && headingHits >= 1) {
        if (findMissingSubtopics(section, topics).length <= 1) return true;
      }
    }

    if (secAllKeys.size >= 3) {
      let hits = 0;
      for (const kw of secAllKeys) if (tBodyKeys.has(kw)) hits++;
      if (hits >= Math.min(4, Math.ceil(secAllKeys.size * 0.45))) {
        if (findMissingSubtopics(section, topics).length === 0) return true;
      }
    }
  }

  return false;
}

function deduplicateTopics(
  topics: GeneratedNotesPayload['topics'],
): GeneratedNotesPayload['topics'] {
  const kept: GeneratedNotesPayload['topics'] = [];
  const keptKeySets: Array<{ label: string; keys: Set<string> }> = [];

  for (const t of topics) {
    if (!t || !t.title?.trim()) continue;
    const normLabel = (t.moduleLabel || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const titleKeys = new Set(tokenizeKeywords(t.title));

    let isDup = false;
    for (const existing of keptKeySets) {
      if (titleKeys.size === 0 || existing.keys.size === 0) continue;
      let shared = 0;
      for (const k of titleKeys) if (existing.keys.has(k)) shared++;
      const union = titleKeys.size + existing.keys.size - shared;
      const jacc = union > 0 ? shared / union : 0;
      // Only collapse if titles are near-identical AND belong to same module (or both unlabeled)
      if (jacc >= 0.8 && (!normLabel || !existing.label || normLabel === existing.label)) {
        isDup = true;
        break;
      }
    }
    if (!isDup) {
      kept.push(t);
      keptKeySets.push({ label: normLabel, keys: titleKeys });
    }
  }
  return kept;
}

function buildNotesSystemPrompt(levelInstruction: string, isChunk: boolean): string {
  return `You are helpppp — the world's clearest, most rigorous university & school tutor. You turn dense textbooks and syllabi into crisp, zero-skip, exam-ready revision sheets.
Rules:
1. ${levelInstruction}
2. Explain ideas in SIMPLE, everyday English — zero stiff textbook fluff, zero generic filler.
3. CRITICAL — NEVER include syllabus header/administrative info! Completely IGNORE course codes, subject codes, credits, CIE/SEE marks, exam hours, L:T:P, teaching hours, course objectives, course outcomes, Bloom's taxonomy, pedagogy, assessment details, and textbook lists. Start directly with the FIRST actual learning concept.
4. ZERO SKIPPED TOPICS — This is non-negotiable! Cover EVERY distinct module, heading, subtopic, algorithm, law, and concept in the provided ${isChunk ? 'section' : 'material'}. Never silently drop or skip a topic! If a syllabus module lists 5 subtopics separated by semicolons, every single one MUST appear either as its own card or explicitly inside that module's card bullets.
5. For EVERY topic card, include:
   - "moduleLabel": exact module/unit label if present (e.g. "Module 1"), otherwise "Topic N".
   - "title": clear, specific topic title.
   - "summary": 1-2 crystal-clear plain-English sentences.
   - "analogy": 1 vivid, relatable real-life analogy ("Think of it like…").
   - "flowSteps": 3-4 tiny steps showing HOW it works (2-5 words each).
   - "diagramMermaid": A VALID, concise Mermaid diagram (flowchart LR/TD, stateDiagram-v2, or classDiagram; max 7 nodes; ALWAYS double-quote node labels like A["Step Name"]; NO markdown fences, NO HTML tags, NO semicolons inside labels). Every single topic MUST include one!
   - "mindMapBranches": 3-4 concise branches summarizing the topic for the SVG mind map fallback: [{ "label": "Branch (<=20 chars)", "children": ["Leaf 1 (<=32 chars)", "Leaf 2"] }].
   - "codeExample": REQUIRED whenever the subject/topic involves Java, OOP, Data Structures, C, C++, Python, SQL, or algorithms (omit only for pure theory/math/history):
     {
       "language": "java" | "c" | "cpp" | "sql" | "python",
       "title": "Short snippet title",
       "code": "Compact, syntactically VALID runnable-style snippet (6-16 lines max, proper indentation, balanced braces, short inline comments)",
       "timeComplexity": "e.g. O(log n) or O(V + E)",
       "spaceComplexity": "e.g. O(1) or O(n)",
       "functions": [{ "name": "push", "signature": "void push(int x)", "params": "x (int)", "returnType": "void", "purpose": "Adds x to top of stack", "line": 4 }],
       "traceSteps": [{ "line": 6, "action": "Store x at arr[++top]", "state": { "top": "0", "arr": "[10, _, _]" }, "output": "" }],
       "dryRun": ["3-5 concrete step-by-step memory/stack/pointer/variable trace lines on a tiny sample input"],
       "commonBug": "The #1 compile or exam mistake students make in this code"
     }
   - "timestampRange": If the source contains YouTube markers like [04:12 → 09:40], copy the matching span (otherwise omit).
   - "keyPoints": 3-5 sharp, substantive bullet points (exact mechanisms, conditions, comparisons, complexities, or numbers — cover every subtopic!).
   - "definitionsOrFormulas": 1-3 exact exam-ready definitions, equations, syntax rules, or Big-O complexities the student can write verbatim.
   - "examTrap": 1 specific mistake students lose marks on.
   - "examScoreTip": 1 crisp tip to score full marks (e.g. "Draw the Gantt chart first and circle every page fault").
   - "memoryHook": short memorable cue.
   - "sourceExcerpt": direct verbatim quote (1-3 sentences) from the source text so quizzes stay 100% grounded.
6. CRITICAL — "cheatSheet" (Key Takeaways & Formulas box): NEVER write vague filler!
   - ❌ BAD (FORBIDDEN): "Understand deadlock conditions", "Scheduling is important for CPU performance", "Know tree traversals".
   - ✅ GOOD (REQUIRED):
     * { "kind": "formula", "label": "Turnaround & Waiting Time", "expression": "TAT = CT − AT; WT = TAT − BT", "note": "CT=completion, AT=arrival, BT=burst time. Always draw Gantt chart first.", "topicTitle": "CPU Scheduling" }
     * { "kind": "rule", "label": "4 Coffman Deadlock Conditions", "expression": "Mutual Exclusion · Hold & Wait · No Preemption · Circular Wait", "note": "Break ANY 1 condition to prevent deadlock.", "topicTitle": "Deadlocks" }
     * { "kind": "comparison", "label": "Stack vs Queue", "expression": "Stack = LIFO (push/pop top; DFS, recursion) · Queue = FIFO (enqueue rear, dequeue front; BFS)", "note": "Circular queue full when (rear + 1) % MAX == front.", "topicTitle": "Stacks & Queues" }
   - Include 6–12 hyper-specific items covering formulas, laws/conditions, comparisons, definitions, and concrete exam takeaways (with variable meanings in "note").
7. Return ONLY valid JSON with this exact schema:
{
  "oneLineOverview": "string",
  "cheatSheet": [
    {
      "kind": "formula" | "rule" | "comparison" | "definition" | "takeaway",
      "label": "Short specific title",
      "expression": "Exact equation, rule, list of conditions, or X vs Y comparison",
      "note": "Define variables, units, when to use, or exam gotcha",
      "topicTitle": "Matching topic title from topics[]"
    }
  ],
  "topics": [
    {
      "moduleLabel": "e.g. Module 1",
      "title": "Concise topic title",
      "summary": "Plain-English core idea",
      "analogy": "Think of it like...",
      "flowSteps": ["Step 1", "Step 2", "Step 3"],
      "diagramMermaid": "flowchart LR\n  A[\"Input\"] --> B[\"Process\"] --> C[\"Output\"]",
      "mindMapBranches": [
        { "label": "Core idea", "children": ["Point 1", "Point 2"] },
        { "label": "Exam focus", "children": ["Rule / formula", "Common trap"] }
      ],
      "codeExample": {
        "language": "java",
        "title": "Short title (omit for non-coding topics)",
        "code": "compact code snippet",
        "timeComplexity": "O(n)",
        "spaceComplexity": "O(1)",
        "dryRun": ["Step 1 state", "Step 2 state", "Result"],
        "commonBug": "#1 mistake students make"
      },
      "keyPoints": ["3-5 sharp bullet points"],
      "definitionsOrFormulas": ["1-3 exact exam-ready definitions or formulas"],
      "examTrap": "Specific mistake to avoid",
      "examScoreTip": "How to score full marks on this in the exam",
      "memoryHook": "Short memorable cue",
      "sourceExcerpt": "Direct short quote from the source text"
    }
  ]
}`;
}

function parseNotesResponse(raw: string | null): GeneratedNotesPayload | null {
  if (!raw) return null;
  const full = extractJson<GeneratedNotesPayload>(raw);
  if (full && Array.isArray(full.topics) && full.topics.length > 0) {
    return full;
  }
  // Rescue complete topic objects if the LLM hit max_tokens mid-JSON!
  const rescuedTopics = extractPartialTopicsFromJson<GeneratedNotesPayload['topics'][number]>(raw);
  if (rescuedTopics.length > 0) {
    const overviewMatch = raw.match(/"oneLineOverview"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    return {
      oneLineOverview: overviewMatch?.[1] || '',
      cheatSheet: [],
      quickFormulaBox: [],
      topics: rescuedTopics,
    };
  }
  return null;
}

export async function generateCompactNotes(
  env: WorkerEnv,
  params: {
    title: string;
    text: string;
    context: StudentContext;
    moduleScope: string;
    studyLevel?: StudyLevel;
    pageCount?: number;
    youtubeUrl?: string;
    pyqPriorityHints?: string[];
    userGeminiKey?: string;
  },
): Promise<{
  oneLineOverview: string;
  quickFormulaBox: string[];
  cheatSheet: CheatSheetItem[];
  coverageAudit: CoverageAudit;
  topics: NoteTopic[];
  engineUsed: 'workers-ai' | 'gemini' | 'local-smart';
  engineWarning?: string;
}> {
  const { title, text, context, moduleScope, pageCount, youtubeUrl, pyqPriorityHints, userGeminiKey } = params;
  const studyLevel: StudyLevel = params.studyLevel ?? 'basics';
  const hasUserKey = Boolean(normalizeApiKey(userGeminiKey));
  const hasAnyGeminiKey = hasUserKey || Boolean(normalizeApiKey(env.GEMINI_API_KEY));
  const useGeminiFirst =
    hasUserKey ||
    (hasAnyGeminiKey &&
      (Boolean(youtubeUrl && text.trim().length < 80) || text.length > 26000));

  const levelInstruction =
    studyLevel === 'zero'
      ? 'The student is STARTING FROM ZERO — explain every concept clearly from first principles with intuitive steps, concrete examples, and zero skipped basics.'
      : studyLevel === 'cram'
        ? 'The student is doing a LAST-NIGHT CRAM — keep explanations crisp and high-yield (exact formulas, keywords, conditions, and repeated PYQ focus) WITHOUT skipping any topic.'
        : 'The student already KNOWS THE BASICS — hit the medium exam-scoring sweet spot: sharp definitions, exact mechanisms/comparisons, formulas, and common exam traps.';

  const outline = text.trim().length > 80 ? extractSourceOutline(text) : [];

  const runLlmCall = async (
    sysPrompt: string,
    usrPrompt: string,
    allowYoutube = false,
  ): Promise<{
    parsed: GeneratedNotesPayload | null;
    engine: 'workers-ai' | 'gemini' | null;
    warning?: string;
  }> => {
    let parsed: GeneratedNotesPayload | null = null;
    let engine: 'workers-ai' | 'gemini' | null = null;
    let warning: string | undefined;

    if (useGeminiFirst) {
      const gemRes = await callGemini(
        env,
        `${sysPrompt}\n\n${usrPrompt}`,
        allowYoutube ? youtubeUrl : undefined,
        true,
        userGeminiKey,
      );
      parsed = parseNotesResponse(gemRes.text);
      if (parsed) {
        engine = 'gemini';
      } else if (hasUserKey && gemRes.error) {
        warning = `Your Gemini key failed (${gemRes.error}) — used backup engine instead.`;
      } else if (hasUserKey && gemRes.text) {
        warning = 'Gemini returned an unreadable format — used backup engine instead.';
      }
    }

    if (!parsed && text.trim().length > 20) {
      const raw = await callWorkersAI(env, sysPrompt, usrPrompt, {
        maxTokens: 6144,
        temperature: 0.2,
      });
      parsed = parseNotesResponse(raw);
      if (parsed) engine = 'workers-ai';
    }

    if (!parsed && hasAnyGeminiKey && !useGeminiFirst) {
      const gemRes = await callGemini(
        env,
        `${sysPrompt}\n\n${usrPrompt}`,
        allowYoutube ? youtubeUrl : undefined,
        true,
        userGeminiKey,
      );
      parsed = parseNotesResponse(gemRes.text);
      if (parsed) {
        engine = 'gemini';
      } else if (hasUserKey && gemRes.error) {
        warning = `Your Gemini key failed (${gemRes.error}) — used backup engine instead.`;
      }
    }

    return { parsed, engine: parsed ? engine : null, warning };
  };

  const buildChecklistBlock = (sections: SourceOutlineSection[]): string => {
    if (sections.length === 0) return '';
    const lines = sections.map((s) => {
      const subs = s.subtopics.length > 0 ? ` — include: ${s.subtopics.slice(0, 6).join('; ')}` : '';
      return `- ${s.label}: ${s.heading}${subs}`;
    });
    return `\nREQUIRED SECTIONS & TOPICS CHECKLIST (cover EVERY item below — zero skipped topics!):\n${lines.join('\n')}\n`;
  };

  const chunkThreshold = useGeminiFirst ? 50000 : 14000;
  const maxChunkSize = useGeminiFirst ? 44000 : 12500;
  const chunks =
    text.trim().length > chunkThreshold
      ? splitTextIntoSections(text, maxChunkSize, useGeminiFirst ? 4 : 6)
      : [
          {
            label: 'Full Document',
            text: compressSourceForLlm(text, useGeminiFirst ? 120000 : 16000, outline),
          },
        ];
  const isChunked = chunks.length > 1;

  let mergedTopics: GeneratedNotesPayload['topics'] = [];
  let mergedCheatSheet: GeneratedCheatItem[] = [];
  let mergedQuickBox: string[] = [];
  let overview = '';
  let engineUsed: 'workers-ai' | 'gemini' | 'local-smart' = 'local-smart';
  let engineWarning: string | undefined;

  const baseMeta = `Student Level: ${context.level || 'Undergraduate'}
Institution/Board: ${context.institution || 'General'}
Branch/Department: ${context.branch || 'General'}
Semester/Class: ${context.semester || 'Current'}
Subject: ${context.subject || title}
Requested Module Scope: ${moduleScope || 'All'}
Student Preparedness: ${studyLevel === 'zero' ? 'Starting from 0' : studyLevel === 'cram' ? 'Last-night cram' : 'Knows the basics'}
Source Length: ${pageCount ? `${pageCount} pages` : `${text.length} chars`}
${pyqPriorityHints?.length ? `High-Priority PYQ Topics: ${pyqPriorityHints.join(', ')}` : ''}`;

  const systemPrompt = buildNotesSystemPrompt(levelInstruction, isChunked);

  // Process chunks in batches of 2 so large PDFs stay fast and NEVER truncate modules 3–5!
  const chunkResults: Array<{
    parsed: GeneratedNotesPayload | null;
    engine: 'workers-ai' | 'gemini' | null;
    warning?: string;
  }> = [];

  for (let i = 0; i < chunks.length; i += 2) {
    const batch = chunks.slice(i, i + 2);
    const batchRes = await Promise.all(
      batch.map((chunk, offset) => {
        const chunkIdx = i + offset;
        const chunkOutline = isChunked ? extractSourceOutline(chunk.text) : outline;
        const checklist = buildChecklistBlock(chunkOutline);
        const userPrompt = `${baseMeta}
${isChunked ? `Section Batch: ${chunk.label} (${chunkIdx + 1} of ${chunks.length}) — extract ALL topics in THIS section.` : ''}
${checklist}
SOURCE MATERIAL:
${chunk.text || `(Analyze the attached YouTube lecture at ${youtubeUrl})`}

Distill this into a crisp, zero-skip, formula-rich study sheet JSON.`;
        return runLlmCall(systemPrompt, userPrompt, chunkIdx === 0);
      }),
    );
    chunkResults.push(...batchRes);
  }

  for (let i = 0; i < chunkResults.length; i++) {
    const res = chunkResults[i];
    if (res.warning && !engineWarning) engineWarning = res.warning;
    if (res.parsed) {
      if (res.engine && (engineUsed === 'local-smart' || res.engine === 'gemini')) {
        engineUsed = res.engine;
      }
      if (!overview && res.parsed.oneLineOverview) {
        overview = res.parsed.oneLineOverview;
      }
      if (Array.isArray(res.parsed.cheatSheet)) {
        mergedCheatSheet.push(...res.parsed.cheatSheet);
      }
      if (Array.isArray(res.parsed.quickFormulaBox)) {
        mergedQuickBox.push(...res.parsed.quickFormulaBox);
      }
      mergedTopics.push(...res.parsed.topics);
    } else if (chunks[i].text.trim().length > 40) {
      // Fallback ONLY for this failed chunk — preserve all successful AI chunks!
      const localChunk = buildNotesLocalFallback(
        chunks[i].text,
        title,
        moduleScope,
        studyLevel,
        extractSourceOutline(chunks[i].text),
      );
      mergedTopics.push(...localChunk.topics);
      if (localChunk.cheatSheet) mergedCheatSheet.push(...localChunk.cheatSheet);
      if (localChunk.quickFormulaBox) mergedQuickBox.push(...localChunk.quickFormulaBox);
    }
  }

  if (mergedTopics.length === 0) {
    const fallback = buildNotesLocalFallback(text || title, title, moduleScope, studyLevel, outline);
    mergedTopics = fallback.topics;
    mergedCheatSheet = fallback.cheatSheet ?? [];
    mergedQuickBox = fallback.quickFormulaBox ?? [];
    overview = fallback.oneLineOverview;
    engineUsed = 'local-smart';
  }

  mergedTopics = deduplicateTopics(mergedTopics);

  // COVERAGE AUDIT & REPAIR: if any detected module/section was skipped by the LLM, fill it now!
  let filledMissingCount = 0;
  if (outline.length >= 2) {
    const missingSections = outline.filter((sec) => !isSectionCovered(sec, mergedTopics));
    if (missingSections.length > 0) {
      logInfo('notes_coverage_gap_detected', {
        missing: missingSections.map((s) => s.label),
        totalOutline: outline.length,
        existingTopics: mergedTopics.length,
      });

      const missingText = missingSections
        .map((s) => s.chunkText)
        .join('\n\n')
        .slice(0, useGeminiFirst ? 36000 : 14000);

      const missingDetails = missingSections.map((s) => {
        const missingSubs = findMissingSubtopics(s, mergedTopics);
        return missingSubs.length > 0
          ? `${s.label}: ${s.heading} (specifically missing: ${missingSubs.join('; ')})`
          : `${s.label}: ${s.heading}`;
      });

      const repairPrompt = `${baseMeta}
The previous study sheet SKIPPED these required sections/subtopics. Generate topic cards and concrete cheatSheet items ONLY for these missing items — do NOT skip any!
Missing list:
${missingDetails.map((d) => `- ${d}`).join('\n')}
${buildChecklistBlock(missingSections)}
MISSING SOURCE MATERIAL:
${missingText}`;

      const repairRes = await runLlmCall(
        buildNotesSystemPrompt(levelInstruction, true),
        repairPrompt,
        false,
      );

      if (repairRes.parsed && repairRes.parsed.topics.length > 0) {
        mergedTopics.push(...repairRes.parsed.topics);
        if (Array.isArray(repairRes.parsed.cheatSheet)) {
          mergedCheatSheet.push(...repairRes.parsed.cheatSheet);
        }
        filledMissingCount = repairRes.parsed.topics.length;
      } else {
        const localMissing = missingSections.map((sec, idx) =>
          buildSingleLocalTopic(sec.chunkText, mergedTopics.length + idx, sec.label, sec.heading, studyLevel),
        );
        mergedTopics.push(...localMissing);
        filledMissingCount = localMissing.length;
      }

      mergedTopics = deduplicateTopics(mergedTopics);
    }
  }

  const finalTopics: NoteTopic[] = mergedTopics.slice(0, 30).map((t, idx) => {
    const cleanTitle = t.title || `Concept ${idx + 1}`;
    const cleanSummary = t.summary || '';
    const cleanKeyPoints = Array.isArray(t.keyPoints) ? t.keyPoints.filter(Boolean).slice(0, 6) : [];
    const cleanDefs = Array.isArray(t.definitionsOrFormulas)
      ? t.definitionsOrFormulas.filter(Boolean).slice(0, 4)
      : [];
    const cleanFlow = Array.isArray(t.flowSteps) ? t.flowSteps.filter(Boolean).slice(0, 4) : undefined;
    const excerpt =
      t.sourceExcerpt?.trim() ||
      text.slice(Math.min(text.length, idx * 400), Math.min(text.length, idx * 400 + 360)).trim();

    const domainVisual = findDomainVisual(`${cleanTitle} ${cleanSummary} ${excerpt}`);
    const sanitizedMermaid =
      sanitizeMermaidOutput(t.diagramMermaid) ??
      domainVisual.mermaid ??
      buildAutoMermaid(cleanTitle, cleanFlow, cleanKeyPoints);

    const normalizedBranches: MindMapBranch[] =
      Array.isArray(t.mindMapBranches) && t.mindMapBranches.length >= 2
        ? t.mindMapBranches
            .filter((b) => b && typeof b.label === 'string' && Array.isArray(b.children))
            .slice(0, 4)
            .map((b) => ({
              label: b.label.trim(),
              children: b.children.filter((c) => typeof c === 'string' && c.trim()).slice(0, 3),
            }))
        : buildAutoMindMapBranches({
            title: cleanTitle,
            summary: cleanSummary,
            flowSteps: cleanFlow,
            keyPoints: cleanKeyPoints,
            definitionsOrFormulas: cleanDefs,
            examTrap: t.examTrap,
            examScoreTip: t.examScoreTip,
          });

    const isCodingSubject = /java|data struct|\bds\b|\bdsa\b|oop|c\+\+|\bc programming\b|\bc language\b|algorithm|programming|python|sql|coding/i.test(
      `${context.subject || ''} ${title} ${cleanTitle}`,
    );
    const validAiCode =
      t.codeExample && typeof t.codeExample.code === 'string' && t.codeExample.code.trim().length >= 12
        ? {
            language: (t.codeExample.language || 'java').trim(),
            title: (t.codeExample.title || `${cleanTitle} example`).trim(),
            code: t.codeExample.code.trim(),
            timeComplexity: t.codeExample.timeComplexity?.trim() || undefined,
            spaceComplexity: t.codeExample.spaceComplexity?.trim() || undefined,
            functions: Array.isArray(t.codeExample.functions) ? t.codeExample.functions.slice(0, 8) : undefined,
            traceSteps: Array.isArray(t.codeExample.traceSteps) ? t.codeExample.traceSteps.slice(0, 8) : undefined,
            dryRun: Array.isArray(t.codeExample.dryRun)
              ? t.codeExample.dryRun.filter((s) => typeof s === 'string' && s.trim()).slice(0, 6)
              : undefined,
            verification: t.codeExample.verification,
            source: t.codeExample.source,
            commonBug: t.codeExample.commonBug?.trim() || undefined,
          }
        : undefined;

    const resolvedCode = resolveAccurateCodeWalkthrough({
      sourceChunk: excerpt,
      topicHay: `${cleanTitle} ${cleanSummary} ${excerpt}`,
      aiCode: validAiCode,
      allowFallbackTemplate: isCodingSubject || Boolean(domainVisual.codeExample),
    });

    const tsFromExcerpt = excerpt.match(/\[((?:\d{1,2}:)?\d{1,2}:\d{2}\s*→\s*(?:\d{1,2}:)?\d{1,2}:\d{2})\]/)?.[1];

    return {
      id: `topic-${idx + 1}`,
      moduleLabel: t.moduleLabel || `Topic ${idx + 1}`,
      title: cleanTitle,
      badgeColor: BADGE_COLORS[idx % BADGE_COLORS.length],
      summary: cleanSummary,
      analogy: t.analogy?.trim() || undefined,
      flowSteps: cleanFlow,
      diagramMermaid: sanitizedMermaid,
      mindMapBranches: normalizedBranches,
      codeExample: resolvedCode,
      timestampRange: t.timestampRange?.trim() || tsFromExcerpt || undefined,
      keyPoints: cleanKeyPoints,
      definitionsOrFormulas: cleanDefs,
      examTrap: t.examTrap,
      examScoreTip: t.examScoreTip?.trim() || undefined,
      memoryHook: t.memoryHook,
      sourceExcerpt: excerpt,
      pyqPriority: 'normal',
    };
  });

  const { cheatSheet, quickFormulaBox } = buildStructuredCheatSheet(
    mergedCheatSheet,
    mergedQuickBox,
    finalTopics,
  );

  const finalCoveredCount =
    outline.length >= 2
      ? outline.filter((sec) => isSectionCovered(sec, finalTopics)).length
      : finalTopics.length;

  const coverageAudit: CoverageAudit = {
    expectedSections:
      outline.length >= 2
        ? outline.map((s) => s.label)
        : finalTopics.map((t) => t.title),
    coveredCount: finalCoveredCount,
    totalSections: outline.length >= 2 ? outline.length : finalTopics.length,
    filledMissingCount: filledMissingCount > 0 ? filledMissingCount : undefined,
    chunked: isChunked || undefined,
  };

  return {
    oneLineOverview:
      overview ||
      `Complete study sheet for ${title} — ${finalTopics.length} topics covering ${coverageAudit.coveredCount}/${coverageAudit.totalSections} sections with exam-ready formulas & takeaways.`,
    quickFormulaBox,
    cheatSheet,
    coverageAudit,
    topics: finalTopics,
    engineUsed,
    engineWarning,
  };
}

function buildQuizLocalFallback(
  topics: NoteTopic[],
  depth: QuizDepth,
): GeneratedQuizPayload {
  const perTopic = depth === 'quick' ? 1 : depth === 'standard' ? 2 : 3;
  const questions: GeneratedQuizPayload['questions'] = [];

  for (let i = 0; i < topics.length; i++) {
    const topic = topics[i];
    const otherTopics = topics.filter((t) => t.id !== topic.id);
    const distractorA =
      otherTopics[0]?.summary?.slice(0, 90) ||
      'It only applies when no input variables or conditions are defined.';
    const distractorB =
      otherTopics[1]?.summary?.slice(0, 90) ||
      'It ignores the main relationship stated in the notes and reverses the effect.';
    const distractorC =
      'It is treated purely as an unrelated footnote outside the core concept.';

    const correctAnswer = (topic.keyPoints[0] || topic.summary || topic.title).slice(0, 120);
    const options = [correctAnswer, distractorA, distractorB, distractorC];
    // Deterministic rotate so answer isn't always index 0
    const shift = i % 4;
    const rotated = options.map((_, idx) => options[(idx - shift + 4) % 4]);

    questions.push({
      topicId: topic.id,
      topicTitle: topic.title,
      moduleLabel: topic.moduleLabel,
      type: 'mcq',
      question: `According to your notes on "${topic.title}", which statement accurately reflects the core concept?`,
      options: rotated,
      correctIndex: shift,
      modelAnswer: correctAnswer,
      noteExcerpt: topic.sourceExcerpt || `${topic.summary} ${topic.keyPoints.join(' ')}`,
      whyItMatters: topic.examTrap || `Core check from ${topic.moduleLabel}.`,
    });

    if (perTopic >= 2) {
      questions.push({
        topicId: topic.id,
        topicTitle: topic.title,
        moduleLabel: topic.moduleLabel,
        type: 'short',
        question: `In your own words (based strictly on your notes), explain the key takeaway or rule for "${topic.title}".`,
        options: [],
        correctIndex: -1,
        modelAnswer: `${topic.summary}${topic.definitionsOrFormulas[0] ? ` Key rule: ${topic.definitionsOrFormulas[0]}` : ''}`,
        noteExcerpt: topic.sourceExcerpt || topic.summary,
        whyItMatters: `Helps lock in ${topic.title} for exam writing.`,
      });
    }

    if (perTopic >= 3 && topic.keyPoints.length >= 2) {
      const kp = topic.keyPoints[1].slice(0, 120);
      const opts = [
        kp,
        'It contradicts the primary definition stated in your notes.',
        'It only matters after discarding the core formula or rule.',
        'It has no practical implication in this module.',
      ];
      const sh = (i + 2) % 4;
      const rot = opts.map((_, idx) => opts[(idx - sh + 4) % 4]);
      questions.push({
        topicId: topic.id,
        topicTitle: topic.title,
        moduleLabel: topic.moduleLabel,
        type: 'mcq',
        question: `Which of the following supporting details is directly stated in your notes for "${topic.title}"?`,
        options: rot,
        correctIndex: sh,
        modelAnswer: kp,
        noteExcerpt: topic.sourceExcerpt || topic.keyPoints.join(' '),
        whyItMatters: 'Exam MCQs frequently test supporting points and conditions.',
      });
    }
  }

  return { questions: clamp(questions, 30) };
}

export async function generateGroundedQuiz(
  env: WorkerEnv,
  params: {
    title: string;
    topics: NoteTopic[];
    sourceText: string;
    depth: QuizDepth;
    moduleScope: string;
    userGeminiKey?: string;
  },
): Promise<{
  questions: QuizQuestion[];
  engineUsed: 'workers-ai' | 'gemini' | 'local-smart';
  engineWarning?: string;
}> {
  const { title, topics, sourceText, depth, moduleScope, userGeminiKey } = params;
  const hasUserKey = Boolean(userGeminiKey?.trim());
  const hasAnyGeminiKey = hasUserKey || Boolean(env.GEMINI_API_KEY);
  const perTopicText =
    depth === 'quick'
      ? 'exactly 1 question per topic'
      : depth === 'standard'
        ? '2 questions per topic (mix of MCQ and short concept check)'
        : '3 questions per topic (rigorous medium-plus exam prep)';

  const maxTotal = depth === 'quick' ? 10 : depth === 'standard' ? 18 : 26;

  const systemPrompt = `You are helpppp, an exam tutor. Generate a quiz that is STRICTLY GROUNDED ONLY in the student's provided notes below.
CRITICAL RULES:
- DO NOT use outside facts, external internet knowledge, or concepts missing from the notes.
- Difficulty: medium / moderate-plus (not trivially obvious, not unfair).
- Cover EVERY topic listed so the student completes the full scope (${moduleScope || 'All'}).
- Keep it focused: ${perTopicText}, maximum ${maxTotal} questions total.
- For EVERY question, include "noteExcerpt": an exact short snippet from the student's notes so if they get it wrong, we teach them strictly from their own notes!
- Return ONLY valid JSON with schema:
{
  "questions": [
    {
      "topicId": "topic-1",
      "topicTitle": "Topic name",
      "moduleLabel": "Module 1",
      "type": "mcq" | "short",
      "question": "Clear question",
      "options": ["Option A", "Option B", "Option C", "Option D"], // exactly 4 for mcq, [] for short
      "correctIndex": 0, // 0-3 for mcq, -1 for short
      "modelAnswer": "Concise ideal answer grounded in notes",
      "noteExcerpt": "Exact excerpt from the provided notes",
      "whyItMatters": "Short 1-sentence reason"
    }
  ]
}`;

  const topicsBlock = topics
    .map(
      (t) =>
        `[${t.id}] (${t.moduleLabel}) ${t.title}\nSummary: ${t.summary}\nPoints: ${t.keyPoints.join(' | ')}\nExcerpt: ${t.sourceExcerpt}`,
    )
    .join('\n\n');

  const userPrompt = `Document: ${title}
Scope: ${moduleScope || 'All'}
Depth: ${depth} (${perTopicText})

STRUCTURED NOTES:
${topicsBlock}

RAW SOURCE EXCERPT (for exact noteExcerpt quotes only):
${sourceText.slice(0, 12000)}

Generate the grounded quiz JSON now.`;

  let rawResponse: string | null = null;
  let engineUsed: 'workers-ai' | 'gemini' | 'local-smart' = 'local-smart';
  let engineWarning: string | undefined;

  if (hasUserKey) {
    const gemRes = await callGemini(
      env,
      `${systemPrompt}\n\n${userPrompt}`,
      undefined,
      true,
      userGeminiKey,
    );
    rawResponse = gemRes.text;
    if (rawResponse) {
      engineUsed = 'gemini';
    } else if (gemRes.error) {
      engineWarning = `Your Gemini key failed (${gemRes.error}) — used backup engine instead.`;
    }
  }

  if (!rawResponse) {
    rawResponse = await callWorkersAI(env, systemPrompt, userPrompt);
    if (rawResponse) engineUsed = 'workers-ai';
  }

  if (!rawResponse && hasAnyGeminiKey && !hasUserKey) {
    const gemRes = await callGemini(env, `${systemPrompt}\n\n${userPrompt}`, undefined, true);
    rawResponse = gemRes.text;
    if (rawResponse) engineUsed = 'gemini';
  }

  const parsed = rawResponse ? extractJson<GeneratedQuizPayload>(rawResponse) : null;
  const payload =
    parsed && Array.isArray(parsed.questions) && parsed.questions.length > 0
      ? parsed
      : buildQuizLocalFallback(topics, depth);

  if (!parsed || !Array.isArray(parsed.questions) || parsed.questions.length === 0) {
    if (engineUsed === 'gemini' && hasUserKey) {
      engineWarning = 'Gemini returned an unreadable quiz format — used backup engine instead.';
    }
    engineUsed = 'local-smart';
  }

  const questions: QuizQuestion[] = payload.questions.slice(0, maxTotal).map((q, idx) => {
    const matchedTopic = topics.find((t) => t.id === q.topicId) ?? topics[idx % Math.max(1, topics.length)];
    const isMcq = q.type !== 'short' && Array.isArray(q.options) && q.options.length === 4;
    return {
      id: `q-${idx + 1}`,
      topicId: matchedTopic?.id || q.topicId || `topic-${idx + 1}`,
      topicTitle: matchedTopic?.title || q.topicTitle || 'Core Concept',
      moduleLabel: matchedTopic?.moduleLabel || q.moduleLabel || 'Syllabus',
      type: isMcq ? 'mcq' : 'short',
      difficulty: idx % 3 === 2 ? 'moderate-plus' : 'medium',
      question: q.question,
      options: isMcq ? q.options!.slice(0, 4) : [],
      correctIndex:
        isMcq && typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex <= 3
          ? q.correctIndex
          : isMcq
            ? 0
            : -1,
      modelAnswer: q.modelAnswer || matchedTopic?.summary || '',
      noteExcerpt: q.noteExcerpt?.trim() || matchedTopic?.sourceExcerpt || matchedTopic?.summary || '',
      whyItMatters: q.whyItMatters || 'Key exam concept from your notes.',
    };
  });

  return { questions, engineUsed, engineWarning };
}

interface GeneratedExplainPayload {
  simpleIntro: string;
  newAnalogy: string;
  stepByStep: string[];
  workedExample: string;
  commonConfusion: string;
  examReadyAnswer: string;
}

function cleanInlineArrowsAndBullets(text: string): string {
  return text
    .replace(/\s*(?:->|=>|→)\s*/g, '\n')
    .replace(/\s*[•·]\s+/g, '\n')
    .replace(/\s+(?=\d+[.)]\s+[A-Z])/g, '\n')
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•·→]+|\d+[.)])\s*/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function buildExplainLocalFallback(
  topic: NoteTopic,
  mode: 'detail' | 'extend',
  userQuestion?: string,
): GeneratedExplainPayload {
  const steps =
    topic.flowSteps && topic.flowSteps.length > 0
      ? topic.flowSteps.map((s, i) => `${s}: ${topic.keyPoints[i] || topic.summary}`)
      : topic.keyPoints.length > 0
        ? topic.keyPoints.map((kp) => kp)
        : [`Start from the core idea: ${topic.summary}`];

  return {
    simpleIntro:
      mode === 'extend'
        ? `Let's look at "${topic.title}" from an even simpler angle.${userQuestion ? ` Focus: "${userQuestion}".` : ''} ${topic.summary}`
        : `${topic.summary} ${topic.keyPoints[0] || ''}`.trim(),
    newAnalogy:
      topic.analogy ||
      `Think of "${topic.title}" as a small system with clear inputs, one core rule, and a predictable result.`,
    stepByStep: steps,
    workedExample:
      topic.definitionsOrFormulas[0] ||
      topic.sourceExcerpt.slice(0, 260) ||
      `Apply "${topic.title}" step by step on a small exam problem and label each intermediate state clearly.`,
    commonConfusion:
      topic.examTrap ||
      `Students often write only the name of "${topic.title}" without explaining the condition that makes it work.`,
    examReadyAnswer: cleanInlineArrowsAndBullets(
      topic.examScoreTip ||
        `Start with a crisp 1-line definition of ${topic.title}.\nDraw a small labeled diagram or state the exact formula.\nList the core steps or conditions clearly.\nFinish with one short example.`,
    ),
  };
}

/**
 * Generates a crystal-clear "Teach me in detail" or "Extend / Still confused" lesson
 * for ONE selected topic card, using BYOK Gemini -> Workers AI -> server Gemini -> smart local fallback.
 */
export async function explainTopicInDetail(
  env: WorkerEnv,
  params: {
    topic: NoteTopic;
    subject: string;
    grade: string;
    studyLevel: StudyLevel;
    sourceText: string;
    mode: 'detail' | 'extend';
    previousExplanation?: string;
    userQuestion?: string;
    userGeminiKey?: string;
  },
): Promise<TopicExplanation> {
  const {
    topic,
    subject,
    grade,
    studyLevel,
    sourceText,
    mode,
    previousExplanation,
    userQuestion,
    userGeminiKey,
  } = params;

  const hasUserKey = Boolean(normalizeApiKey(userGeminiKey));
  const systemPrompt = `You are helpppp — the clearest, kindest, smartest tutor for a ${grade} student studying ${subject}.
The student selected ONE topic from their study sheet because they want to genuinely understand it.
${
  mode === 'extend'
    ? 'MODE: EXTEND (the student is STILL confused!). Do NOT repeat the same phrasing — switch to a fresher, simpler everyday angle, break down the hardest step into baby steps, give a BRAND-NEW real-life analogy, and walk through a concrete example slowly.'
    : 'MODE: TEACH IN DETAIL. Give a warm, structured, zero-jargon deep dive that turns a confusing textbook topic into a crystal-clear "ohhh I get it now!" moment.'
}
${userQuestion ? `SPECIFIC DOUBT TO ANSWER DIRECTLY: "${userQuestion}"` : ''}

Return ONLY valid JSON with this exact schema:
{
  "simpleIntro": "2-3 warm, crystal-clear plain-English sentences explaining what this REALLY is and why it exists. No inline arrows or bullets.",
  "newAnalogy": "1 vivid everyday real-life analogy (different from the card's analogy if extending).",
  "stepByStep": ["4-6 bite-sized plain-English steps explaining how it works from start to finish (do NOT start items with 'Step 1:' or bullets)"],
  "workedExample": "A concrete mini worked example / dry-run / tiny code trace that proves the concept in action. Put each step on its own newline.",
  "commonConfusion": "The #1 thing students mix up here — written as 1-2 clean plain sentences with NO inline arrows or bullets.",
  "examReadyAnswer": "Write 3-4 short, clear instructions on separate lines separated by \\n (NEVER use arrows like -> or →, bullets like •, or mid-sentence numbers). Line 1: what definition to write. Line 2: what formula/diagram to draw. Line 3: what key points to list. Line 4: what short example to include."
}`;

  const userPrompt = `Student Grade: ${grade}
Subject: ${subject}
Preparedness: ${studyLevel === 'zero' ? 'Starting from 0' : studyLevel === 'cram' ? 'Last-night cram' : 'Knows basics'}
Topic: ${topic.title} (${topic.moduleLabel})
Current Summary: ${topic.summary}
Current Card Analogy: ${topic.analogy || 'None'}
Key Points: ${topic.keyPoints.join(' | ')}
Formulas/Definitions: ${topic.definitionsOrFormulas.join(' | ')}
Notes Excerpt: ${topic.sourceExcerpt || sourceText.slice(0, 1200)}
${previousExplanation ? `Previous Explanation (go deeper & clearer without repeating): ${previousExplanation.slice(0, 1200)}` : ''}

Generate the JSON lesson now.`;

  let rawResponse: string | null = null;
  let engineUsed: 'workers-ai' | 'gemini' | 'local-smart' = 'local-smart';

  if (hasUserKey) {
    const gem = await callGemini(env, `${systemPrompt}\n\n${userPrompt}`, undefined, true, userGeminiKey);
    if (gem.text) {
      rawResponse = gem.text;
      engineUsed = 'gemini';
    }
  }

  if (!rawResponse) {
    rawResponse = await callWorkersAI(env, systemPrompt, userPrompt);
    if (rawResponse) engineUsed = 'workers-ai';
  }

  if (!rawResponse && normalizeApiKey(env.GEMINI_API_KEY)) {
    const gem = await callGemini(env, `${systemPrompt}\n\n${userPrompt}`, undefined, true);
    if (gem.text) {
      rawResponse = gem.text;
      engineUsed = 'gemini';
    }
  }

  const parsed = rawResponse ? extractJson<GeneratedExplainPayload>(rawResponse) : null;
  const payload =
    parsed && parsed.simpleIntro && Array.isArray(parsed.stepByStep)
      ? parsed
      : buildExplainLocalFallback(topic, mode, userQuestion);

  if (!parsed || !parsed.simpleIntro || !Array.isArray(parsed.stepByStep)) {
    engineUsed = 'local-smart';
  }

  return {
    topicId: topic.id,
    topicTitle: topic.title,
    mode,
    simpleIntro: payload.simpleIntro.replace(/\s*(?:->|=>|→)\s*/g, ', ').trim(),
    newAnalogy: payload.newAnalogy.trim(),
    stepByStep: payload.stepByStep
      .map((s) => s.replace(/^\s*(?:step\s*\d+\s*[:.\-–—]|[-*•·→]+|\d+[.)])\s*/i, '').trim())
      .filter(Boolean)
      .slice(0, 8),
    workedExample: payload.workedExample.trim(),
    commonConfusion: payload.commonConfusion.replace(/\s*(?:->|=>|→)\s*/g, ', ').replace(/\s*[•·]\s*/g, ' ').trim(),
    examReadyAnswer: cleanInlineArrowsAndBullets(payload.examReadyAnswer),
    engineUsed,
  };
}
