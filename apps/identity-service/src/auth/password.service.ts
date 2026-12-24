import { Injectable, OnModuleInit } from '@nestjs/common';
import argon2 from 'argon2';

const ARGON2_OPTIONS: argon2.HashOptions & { raw: false } = {
  type: argon2.argon2id,
  memoryCost: 65536, // 64 MiB
  timeCost: 3,
  parallelism: 4,
  raw: false,
};

@Injectable()
export class PasswordService implements OnModuleInit {
  private dummyHash = '';

  async onModuleInit(): Promise<void> {
    this.dummyHash = await this.hash('timing-safe-dummy-value-never-used');
  }

  async hash(plainPassword: string): Promise<string> {
    return argon2.hash(plainPassword, ARGON2_OPTIONS);
  }

  async verify(hash: string, plainPassword: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, plainPassword);
    } catch {
      return false;
    }
  }

  /**
   * Executes a dummy Argon2id verification when a user is not found
   * to reduce response-time side-channel differences.
   */
  async verifyDummy(plainPassword: string): Promise<void> {
    if (!this.dummyHash) {
      return;
    }
    try {
      await argon2.verify(this.dummyHash, plainPassword);
    } catch {
      // Ignore dummy verification failures
    }
  }
}
