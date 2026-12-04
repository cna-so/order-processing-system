import { DomainError } from '../errors/domain-error';

export class InvalidTransitionError extends DomainError {
  constructor(machine: string, from: string, to: string) {
    super(
      'INVALID_STATE_TRANSITION',
      `${machine}: transition ${from} -> ${to} is not allowed`,
      'INVALID_STATE',
      { machine, from, to },
    );
  }
}

/** Table-driven state machine. Keys are source states, values the allowed targets. */
export class StateMachine<S extends string> {
  constructor(
    readonly name: string,
    private readonly table: Readonly<Record<S, readonly S[]>>,
  ) {}

  states(): S[] {
    return Object.keys(this.table) as S[];
  }

  can(from: S, to: S): boolean {
    return this.table[from].includes(to);
  }

  assert(from: S, to: S): void {
    if (!this.can(from, to)) {
      throw new InvalidTransitionError(this.name, from, to);
    }
  }

  isTerminal(state: S): boolean {
    return this.table[state].length === 0;
  }

  /** States from which `to` can be entered; feeds conditional `UPDATE ... WHERE status IN (...)`. */
  sourcesOf(to: S): S[] {
    return this.states().filter((state) => this.can(state, to));
  }
}
