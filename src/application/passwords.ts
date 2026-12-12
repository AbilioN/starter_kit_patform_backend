import argon2 from 'argon2';

/** argon2id hashes (docs/29 §4.1). The cost is lowered only in the tests. */
export class PasswordHasher {
  private dummyHash: Promise<string> | null = null;

  constructor(private readonly options: { memoryCost?: number; timeCost?: number; parallelism?: number } = {}) {}

  hash(password: string): Promise<string> {
    return argon2.hash(password, { type: argon2.argon2id, ...this.options });
  }

  async verify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }

  /**
   * Spends the same time as a real check when there is no account, so the
   * login answer's timing does not reveal whether an e-mail is registered.
   */
  async burn(password: string): Promise<void> {
    this.dummyHash ??= this.hash('not-a-real-password');
    await this.verify(await this.dummyHash, password);
  }
}
