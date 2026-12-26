export type EducationLevel =
  | 'School'
  | 'Diploma'
  | 'Undergraduate'
  | 'Degree'
  | 'Postgraduate'
  | 'Competitive Exam';

export type StudyLevel = 'zero' | 'basics' | 'cram';

export interface StudentContext {
  level: EducationLevel;
  grade?: string; // e.g. "9th Grade", "10th Grade", "12th", "Sem 3"
  institution: string;
  branch: string;
  semester: string;
  subject: string;
}

export type SourceFileType = 'docx' | 'pdf' | 'pptx' | 'ppt' | 'youtube';

export interface SourceDocument {
  id: string;
  title: string;
  sourceType: SourceFileType;
  text: string;
  pageCount?: number;
  youtubeUrl?: string;
  detectedModules?: string[];
  rawFileName?: string;
  createdAt: string;
}

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  kind: 'folder' | 'pdf' | 'docx' | 'pptx' | 'ppt' | 'gdoc' | 'gslides' | 'text' | 'other';
  url: string;
  sizeBytes?: number;
  modifiedTime?: string;
  supported: boolean;
}

export interface DriveListResponse {
  ok: boolean;
  provider: 'public-api' | 'public-html' | 'oauth';
  targetType: 'folder' | 'file';
  id: string;
  title?: string;
  items: DriveFileItem[];
  warning?: string;
}

export interface SavedDriveBookmark {
  id: string;
  url: string;
  label: string;
  savedAt: string;
}

export interface VideoRecommendation {
  title: string;
  channel?: string;
  url: string;
  isSearchFallback?: boolean;
  matchesTopic: string;
  alsoCovers: string[];
  matchNote: string;
}

export interface MindMapBranch {
  label: string;
  children: string[];
}

export interface CodeFunctionInfo {
  name: string;
  signature: string;
  params: string;
  returnType: string;
  purpose: string;
  line?: number;
}

export interface CodeDryRunStep {
  line?: number;
  action: string;
  state?: Record<string, string>;
  output?: string;
}

export interface CodeVerification {
  status: 'verified-template' | 'verified-static' | 'pdf-extracted' | 'ai-draft';
  label: string;
  issues: string[];
}

export interface CodeWalkthrough {
  language: string;
  title: string;
  code: string;
  timeComplexity?: string;
  spaceComplexity?: string;
  dryRun?: string[];
  traceSteps?: CodeDryRunStep[];
  functions?: CodeFunctionInfo[];
  verification?: CodeVerification;
  source?: 'pdf' | 'template' | 'ai';
  commonBug?: string;
}

export interface NoteTopic {
  id: string;
  moduleLabel: string;
  title: string;
  badgeColor: 'indigo' | 'emerald' | 'amber' | 'rose' | 'sky' | 'violet';
  summary: string;
  analogy?: string;
  flowSteps?: string[];
  diagramMermaid?: string;
  mindMapBranches?: MindMapBranch[];
  codeExample?: CodeWalkthrough;
  keyPoints: string[];
  definitionsOrFormulas: string[];
  examTrap?: string;
  examScoreTip?: string;
  memoryHook?: string;
  timestampRange?: string;
  sourceExcerpt: string;
  pyqPriority?: 'high' | 'medium' | 'normal';
  matchedPyqs?: RepeatedQuestion[];
  youtubeSuggestions?: VideoRecommendation[];
}

export interface RepeatedQuestion {
  question: string;
  years: string[];
  frequency: number;
  relatedTopic: string;
  source: 'community' | 'uploaded-pyq' | 'web-search';
  examTip: string;
}

export interface PyqMatchResult {
  searched: boolean;
  foundCount: number;
  sourcesUsed: Array<'community' | 'uploaded-pyq' | 'web-search'>;
  webLinks: Array<{ title: string; url: string; snippet: string }>;
  repeatedQuestions: RepeatedQuestion[];
  priorityTopics: string[];
  note: string;
}

export interface CheatSheetItem {
  kind: 'formula' | 'definition' | 'rule' | 'comparison' | 'takeaway';
  label: string;
  expression: string;
  note?: string;
  topicId?: string;
  moduleLabel?: string;
}

export interface CoverageAudit {
  expectedSections: string[];
  coveredCount: number;
  totalSections: number;
  filledMissingCount?: number;
  chunked?: boolean;
}

export interface StudyNotesSheet {
  id: string;
  title: string;
  subject: string;
  level: string;
  branch: string;
  semester: string;
  moduleScope: string;
  studyLevel?: StudyLevel;
  sourceType: SourceFileType;
  sourcePageCount?: number;
  oneLineOverview: string;
  quickFormulaBox: string[];
  cheatSheet?: CheatSheetItem[];
  coverageAudit?: CoverageAudit;
  topics: NoteTopic[];
  pyqAnalysis: PyqMatchResult;
  recommendedVideos?: Array<{
    title: string;
    channel: string;
    url: string;
    kind: 'playlist' | 'video';
    note: string;
    topicLabel?: string;
    queryUsed?: string;
    isSearchFallback?: boolean;
    fromPlaylist?: boolean;
    timestampRange?: string;
    startSeconds?: number;
  }>;
  engineUsed: 'workers-ai' | 'gemini' | 'local-smart';
  engineWarning?: string;
  targetPagesHint: string;
  createdAt: string;
  sourceText: string;
}

export type QuizDepth = 'quick' | 'standard' | 'exam-ready';

export interface QuizQuestion {
  id: string;
  topicId: string;
  topicTitle: string;
  moduleLabel: string;
  type: 'mcq' | 'short';
  difficulty: 'medium' | 'moderate-plus';
  question: string;
  options: string[]; // 4 options for mcq, empty for short
  correctIndex: number; // for mcq
  modelAnswer: string; // concise ideal answer for short checks & explanations
  noteExcerpt: string; // STRICT quote from student's own uploaded notes
  whyItMatters: string;
}

export interface QuizSessionData {
  id: string;
  notesId: string;
  title: string;
  depth: QuizDepth;
  moduleScope: string;
  questions: QuizQuestion[];
  engineUsed: 'workers-ai' | 'gemini' | 'local-smart';
  engineWarning?: string;
  createdAt: string;
}

export interface LibraryItemDTO {
  id: string;
  kind: 'pyq' | 'notes';
  title: string;
  level: string;
  institution: string;
  branch: string;
  semester: string;
  subject: string;
  examYear: string;
  topics: string[];
  questionCount: number;
  hasFile: boolean;
  hasNotes?: boolean;
  sourceKind?: 'seed' | 'upload';
  fileName: string;
  fileSize: number;
  pageCount: number;
  createdAt: string;
}

export interface TopicExplanation {
  topicId: string;
  topicTitle: string;
  mode: 'detail' | 'extend';
  simpleIntro: string;
  newAnalogy: string;
  stepByStep: string[];
  workedExample: string;
  commonConfusion: string;
  examReadyAnswer: string;
  engineUsed: 'workers-ai' | 'gemini' | 'local-smart';
}

export interface BackendCapabilities {
  appName: string;
  workersAiConfigured: boolean;
  geminiConfigured: boolean;
  webSearchConfigured: boolean;
  docxConverterConfigured: boolean;
  turnstileSiteKey?: string;
  libraryCount: number;
  pyqCount: number;
  notesCount: number;
}
