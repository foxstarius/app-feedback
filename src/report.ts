/** "other" is for an app that doesn't ask which it is. */
export type FeedbackKind = "problem" | "idea" | "other";

export interface ReportError {
  message: string;
  stack?: string;
  source?: string;
  at?: string;
}

export interface ReportLogLine {
  level: string;
  message: string;
  at?: string;
}

export interface ReportRequest {
  method: string;
  url: string;
  /** 0 when there was no response. */
  status: number;
  message?: string;
  durationMs?: number;
  at?: string;
}

/** What the browser sends, after `cleanReport` has checked it. */
export interface Report {
  kind: FeedbackKind;
  title: string;
  description: string;
  url: string;
  userAgent: string;
  viewport?: { width: number; height: number };
  colorMode?: string;
  errors: ReportError[];
  console: ReportLogLine[];
  requests: ReportRequest[];
  /** PNG or JPEG data URLs. */
  screenshots: string[];
}
