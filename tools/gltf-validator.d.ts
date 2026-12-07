declare module 'gltf-validator' {
  export interface ValidationReport {
    issues: {
      numErrors: number;
      numWarnings: number;
      numInfos: number;
      numHints: number;
      messages: unknown[];
    };
  }

  export function validateBytes(
    bytes: Uint8Array,
    options?: { uri?: string; maxIssues?: number },
  ): Promise<ValidationReport>;
}
