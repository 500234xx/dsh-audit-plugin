/** Only business output is persisted; DSH remains the owner of chat and tool history. */
export type FindingKind = 'confirmed' | 'insufficient';
export type Outcome = 'no_issue' | 'issue' | 'insufficient';
/** Requirements frozen from the uploaded Excel row; model writes cannot redefine them. */
export interface CheckpointDefinition {
    id: string;
    requirement: string;
    source: { field: string; ref: string; fragment: string };
}
export interface CheckpointResult {
    checkpointId: string;
    status: 'supported' | 'contradicted' | 'missing' | 'blocked' | 'pending';
    /** Zero-based references into this record's verified evidence, never another finding or item. */
    evidenceLinks: { evidenceIndex: number; relation: 'support' | 'contradict'; reason: string }[];
    gap: string;
    checkedScope: string;
}
export interface Item {
    id: string;
    title: string;
    question: string;
    standard: string;
    materials: string;
    checks: string;
    risks: string;
    source: string;
    checkpoints?: CheckpointDefinition[];
}
/** Scope established from original checklist rows and a human instruction, never from Agent-selected items. */
export interface ChecklistScope {
    version: 1;
    mode: 'all' | 'subset';
    confirmedBy: 'page' | 'human';
    rows: { path: string; name?: string; digest: string; sheet: string; row: number; source: string }[];
}
export interface Evidence {
    /** Present on newly verified file evidence; historical results remain readable. */
    receiptId?: string;
    origin?: 'text' | 'visual';
    visualCallId?: string;
    path: string;
    locator: string;
    quote: string;
    /** Visual observations are not represented as OCR/verbatim quotations. */
    observation?: string;
    /** The precise fact this source directly supports for this item. */
    support?: string;
    position?: { page?: number; sheet?: string; range?: string; line?: number };
}
export interface Policy {
    id: string;
    name: string;
    documentNumber: string;
    article: string;
    text: string;
}
export interface Classification {
    id: string;
    levels: [
        string,
        string,
        string
    ];
    examples: string[];
}
export interface Finding {
    id: string;
    kind: FindingKind;
    /** Required for current Agent writes; absent on preserved historical results. */
    basis?: 'documented_fact' | 'material_not_located';
    summary: string;
    body: string;
    classificationId: string | null;
    classification: [
        string,
        string,
        string
    ] | null;
    evidence: Evidence[];
    missingEvidence: string[];
    policyIds: string[];
    policies: Policy[];
    applicability: string;
    suggestion: string;
}
export interface AuditRecord {
    id: string;
    itemId: string;
    index: string;
    title: string;
    outcome: Outcome;
    body: string;
    evidence: Evidence[];
    findings: Finding[];
    attachments: string;
    feedback: string;
    checks?: CheckpointResult[];
}
export interface Workpaper {
    id: string;
    index: string;
    classificationId: string | null;
    classification: [
        string,
        string,
        string
    ] | null;
    title: string;
    body: string;
    recordIds: string[];
    findingIds: string[];
    policies: Policy[];
    policyBasis: string;
    suggestion: string;
    remediation: string;
    auditeeOpinion: string;
}
export interface Result {
    schemaVersion: 1;
    sessionId: string;
    workspace: string;
    project: {
        name: string;
        auditee: string;
        date: string;
        indexPrefix: string;
        preparer: string;
        reviewer: string;
    };
    items: Item[];
    scope?: ChecklistScope;
    records: AuditRecord[];
    workpapers: Workpaper[];
    referenceDigest: string;
    referenceSnapshot?: import('./references.js').ReferenceSnapshot;
    createdAt: string;
    updatedAt: string;
    completedAt: string | null;
    revision: number;
    humanEdited: boolean;
    /** Item IDs whose visible record/workpaper text was changed by a human. Absent on legacy results. */
    humanEditedItemIds?: string[];
}
export interface SessionContext {
    sessionId: string;
    workspace: string;
    /** Trusted native successful read_image calls, supplied by the tool adapter only. */
    visualReads?: { imagePath: string; callId: string }[];
}
export interface Summary {
    sessionId: string;
    projectName: string;
    auditee: string;
    updatedAt: string;
    recordCount: number;
    workpaperCount: number;
    revision: number;
    workspace?: string;
    createdAt?: string;
    itemCount?: number;
    status?: import('./runs.js').RunStatus;
    errorCount?: number;
}
