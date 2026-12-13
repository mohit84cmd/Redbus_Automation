import * as fs from 'fs';
import * as path from 'path';
import { MemorySaver } from '@langchain/langgraph';
import type { Checkpoint, CheckpointMetadata, PendingWrite } from '@langchain/langgraph-checkpoint';
import type { RunnableConfig } from '@langchain/core/runnables';

interface SerializedThreadStore {
  storage: Record<string, Record<string, [string, string, string | undefined]>>;
  writes: Record<string, Record<string, [string, string, string, string?]>>;
}

function encodeBytes(u8: Uint8Array): string {
  return Buffer.from(u8).toString('base64');
}

function decodeBytes(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/**
 * File-backed LangGraph checkpointer extending `MemorySaver` so Spec-to-PR
 * HITL pauses (`interruptBefore: ['openPr']`) persist across CLI restarts.
 */
export class FileCheckpointSaver extends MemorySaver {
  private readonly dir: string;

  constructor(dir = path.resolve(process.cwd(), 'agent-results/checkpoints')) {
    super();
    this.dir = dir;
    this.loadAllFromDisk();
  }

  private threadFilePath(threadId: string): string {
    const safeId = threadId.replace(/[^a-zA-Z0-9._-]/g, '_');
    return path.join(this.dir, `${safeId}.json`);
  }

  private loadAllFromDisk(): void {
    if (!fs.existsSync(this.dir)) return;
    for (const file of fs.readdirSync(this.dir)) {
      if (!file.endsWith('.json')) continue;
      this.loadThread(file.slice(0, -5));
    }
  }

  private loadThread(threadId: string): void {
    const filePath = this.threadFilePath(threadId);
    if (!fs.existsSync(filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as SerializedThreadStore;
      const nsMap: Record<string, Record<string, [Uint8Array, Uint8Array, string | undefined]>> = {};
      for (const [ns, cpMap] of Object.entries(raw.storage ?? {})) {
        nsMap[ns] = {};
        for (const [cpId, [cpB64, metaB64, parentId]] of Object.entries(cpMap)) {
          nsMap[ns][cpId] = [decodeBytes(cpB64), decodeBytes(metaB64), parentId];
        }
      }
      this.storage[threadId] = nsMap;

      for (const [outerKey, innerMap] of Object.entries(raw.writes ?? {})) {
        const decodedInner: Record<string, [string, string, Uint8Array, string?]> = {};
        for (const [innerKey, [tId, ch, b64, tp]] of Object.entries(innerMap)) {
          decodedInner[innerKey] = [tId, ch, decodeBytes(b64), tp];
        }
        this.writes[outerKey] = decodedInner;
      }
    } catch {
      // Ignore corrupt checkpoint files
    }
  }

  private persistThread(threadId: string): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const threadStorage = this.storage[threadId] ?? {};
    const serializedStorage: SerializedThreadStore['storage'] = {};

    for (const [ns, cpMap] of Object.entries(threadStorage)) {
      serializedStorage[ns] = {};
      for (const [cpId, [cpBytes, metaBytes, parentId]] of Object.entries(cpMap)) {
        serializedStorage[ns][cpId] = [encodeBytes(cpBytes), encodeBytes(metaBytes), parentId];
      }
    }

    const serializedWrites: SerializedThreadStore['writes'] = {};
    const jsonPrefix = `${JSON.stringify([threadId]).slice(0, -1)},`;
    for (const [outerKey, innerMap] of Object.entries(this.writes)) {
      if (outerKey.startsWith(jsonPrefix) || outerKey.startsWith(`${threadId}::`)) {
        serializedWrites[outerKey] = {};
        for (const [innerKey, [tId, ch, valBytes, tp]] of Object.entries(innerMap)) {
          serializedWrites[outerKey][innerKey] = [tId, ch, encodeBytes(valBytes), tp];
        }
      }
    }

    const payload: SerializedThreadStore = {
      storage: serializedStorage,
      writes: serializedWrites,
    };
    fs.writeFileSync(this.threadFilePath(threadId), JSON.stringify(payload, null, 2), 'utf-8');
  }

  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
  ): Promise<RunnableConfig> {
    const out = await super.put(config, checkpoint, metadata);
    const threadId = config.configurable?.thread_id;
    if (typeof threadId === 'string' && threadId) {
      this.persistThread(threadId);
    }
    return out;
  }

  async putWrites(
    config: RunnableConfig,
    writes: PendingWrite[],
    taskId: string,
    taskPath?: string,
  ): Promise<void> {
    await super.putWrites(config, writes, taskId, taskPath);
    const threadId = config.configurable?.thread_id;
    if (typeof threadId === 'string' && threadId) {
      this.persistThread(threadId);
    }
  }
}
