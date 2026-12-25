import { describe, expect, it } from 'bun:test';
import { columnShape } from './columns.js';

describe('columnShape', () => {
  it('reads short record references as an id column', () => {
    expect(columnShape(['#227', '#228', '#97'])).toBe('id');
    expect(columnShape(['MIN-12', 'MIN-130'])).toBe('id');
  });

  it('leaves plain numbers to the number kind', () => {
    expect(columnShape(['3', '12', '40'])).toBeNull();
  });

  it('reads a few repeated words as tags', () => {
    expect(columnShape(['seguridad', 'seguridad', 'utilidad', 'ventas', 'utilidad'])).toBe('tag');
    expect(columnShape(['chico', 'mediano', 'chico', 'grande'])).toBe('tag');
  });

  it('does not take titles, unique values or too few rows for tags', () => {
    expect(columnShape(['Panel superadmin: que nadie pueda entrar', 'Que el precio de los extras', 'Otra idea'])).toBeNull();
    expect(columnShape(['ana', 'beto', 'carla'])).toBeNull();
    expect(columnShape(['chico', 'chico'])).toBeNull();
  });

  it('ignores empty cells', () => {
    expect(columnShape(['', null, undefined])).toBeNull();
    expect(columnShape(['chico', '', 'chico', 'grande', null])).toBe('tag');
  });
});
