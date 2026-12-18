import { describe, it, expect } from 'vitest';
import { Table } from '../src/model/relational';
import { VectorAttribute, typedAttribute } from '../src/datafinder/typed-attributes';
import { FinderResult } from '../src/datafinder/runner';
import { NoOperation } from '../src/model/relational';

const table = new Table('companies', []);
const embedding = new VectorAttribute('Embedding', 'embedding', 'VECTOR(3)', table);

const sql = (dialect: 'postgres' | 'duckdb' | 'databricks', ...columns: never[]) =>
  new FinderResult(null, null, columns, table, new NoOperation()).toSql(dialect);

describe('a vector attribute', () => {
  it('is the attribute of a VECTOR column, with the length of its vectors', () => {
    const attribute = typedAttribute('embedding', 'VECTOR(1536)', table);
    expect(attribute).toBeInstanceOf(VectorAttribute);
    expect((attribute as VectorAttribute).dimension()).toBe(1536);
    expect(typedAttribute('embedding', 'VECTOR', table)).toBeInstanceOf(VectorAttribute);
    expect((typedAttribute('embedding', 'VECTOR', table) as VectorAttribute).dimension()).toBeUndefined();
  });

  it('is compared by a distance, which is a number', () => {
    expect(embedding.cosineDistance([1, 0, 0]).numberKind()).toBe('double');
    expect(embedding.l2Distance([1, 0, 0]).displayName).toBe('L2 Distance Embedding');
  });


  it('is written for Databricks (PostgreSQL and DuckDB are specced: cosine_distance_of_each_company)', () => {
    const databricks = sql('databricks', embedding.l2Distance([1, 2, 3]) as never);
    expect(databricks).toContain('SQRT(AGGREGATE(ZIP_WITH(t0.embedding, CAST(ARRAY(1.0, 2.0, 3.0) AS ARRAY<FLOAT>)');
    expect(databricks).not.toMatch(/L2_DISTANCE|VECTOR/);
  });
});

