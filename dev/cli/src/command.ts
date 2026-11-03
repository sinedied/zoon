/** A dev CLI command. `run` gets the arguments after the command name and returns the process exit code. */
export interface Command {
  /** One line for `opz --help`. */
  summary: string;
  /** Full usage text for `opz <command> --help`. */
  usage: string;
  run(args: string[]): Promise<number>;
}
