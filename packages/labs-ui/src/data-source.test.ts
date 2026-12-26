import { describe, it, expect } from 'vitest';
import { pickQuerySource, type LabsDataSource } from './data-source';

const stub = (id: string, kind: LabsDataSource['kind']): LabsDataSource => ({
  id,
  label: id,
  kind,
  load: async () => { throw new Error('not used in pickQuerySource tests'); },
});

const queryA = stub('feed-a', 'query');
const queryB = stub('feed-b', 'query');
const files = stub('local', 'file');

describe('pickQuerySource', () => {
  it('keeps the active source when it is a query source', () => {
    expect(pickQuerySource([queryA, queryB, files], 'feed-b')).toBe(queryB);
  });

  it('moves off a file source onto the first query source', () => {
    expect(pickQuerySource([files, queryA, queryB], 'local')).toBe(queryA);
  });

  it('returns null when the host has no query sources', () => {
    expect(pickQuerySource([files], 'local')).toBeNull();
  });
});
