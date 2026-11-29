export type Stage='draft'|'scientific'|'safety'|'sandbox';
export type Role='creator'|'scientific-reviewer'|'safety-reviewer';
export type ReviewDecision='approve'|'return';
export const STAGES:Stage[]=['draft','scientific','safety','sandbox'];
export const ROLES:Role[]=['creator','scientific-reviewer','safety-reviewer'];
export const CATEGORIES=['Oncology','Neurology','Cardiometabolic','Infectious disease','Rare disease','Maternal health','Immunology','Mental health'];
export interface ReviewerReputation{signedReviews:number;approvedPots:number;confirmedReplications:number;failedReplications:number}
export interface Identity{id:string;handle:string;role:Role;createdAt:string;isOwner:boolean;invitedBy?:string;credentials?:string;reviewStatement?:string;reviewsCompleted?:number;reputation?:ReviewerReputation}
export interface RigorChecklist{namedEffect:string;comparisonBaseline:string;numericThreshold:string;fixtureVersion:string;noPatientData:boolean;noWetLab:boolean;noMedicalClaims:boolean;wrongIf:string}
export interface PotInput{title:string;category:string;model:string;pathway:string;hypothesis:string;method:string;exclusions:string;credits:number;rigor:RigorChecklist}
export type EvidenceTier='simulation'|'preregistered'|'independently-replicated'|'lab-verified';
export interface Preregistration{hypothesis:string;method:string;thresholdPct:number;model:string;lockedAt:string;rigor?:RigorChecklist;receiptHash?:string}
export interface Pot extends PotInput{id:string;stage:Stage;creatorId:string;preregistration?:Preregistration;evidenceTier?:EvidenceTier;scientificAssignee?:string;safetyAssignee?:string;scientificReviewer?:string;safetyReviewer?:string;scientificRationale?:string;safetyRationale?:string;source:'fixture'|'user';createdAt:string;updatedAt:string}
export interface PotView extends Pot{creatorHandle:string;scientificAssigneeHandle?:string;safetyAssigneeHandle?:string;scientificReviewerHandle?:string;safetyReviewerHandle?:string}
export interface Receipt{seq:number;type:string;potId:string|null;actorId:string|null;at:string;payload:unknown;hash:string;prevHash:string;signature:string}
export interface LedgerVerification{valid:boolean;count:number;brokenAt?:number}
export interface SandboxMetrics{baseline:number;modeled:number;deltaPct:number;thresholdPct:number;sensitivityLow:number;sensitivityHigh:number;passed:boolean;nullResult:boolean}
export type RunKind='original'|'replication';
export interface SandboxRun{id:string;potId:string;status:'complete';seed:string;engineVersion:string;fixtureVersion:string;modelId:string;modelVersion:string;startedAt:string;completedAt:string;metrics:SandboxMetrics;artifactHash:string;summary:string;kind?:RunKind;runnerId?:string;runnerHandle?:string;originalRunId?:string;confirmsOriginal?:boolean}
export const label=(s:string)=>s[0].toUpperCase()+s.slice(1).replace('-',' ');

export type InviteStatus='pending'|'accepted'|'revoked';
export interface Invite{id:string;handle:string;role:Role;status:InviteStatus;createdAt:string;expiresAt:string;createdBy:string;acceptedBy?:string;code?:string}
export interface AssignmentInput{scientificReviewerId:string;safetyReviewerId:string}
