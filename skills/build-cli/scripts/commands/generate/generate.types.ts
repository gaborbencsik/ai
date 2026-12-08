export type GenerateOptions = {
  spec: string;
  out: string;
  name?: string;
  dryRun: boolean;
  force: boolean;
  output: "text" | "json";
};
