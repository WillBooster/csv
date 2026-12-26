export interface Comments {
  leading: string[];
  before: WeakMap<object, string[]>;
  trailing: string[];
  header?: string[];
}

export const commentsByData = new WeakMap<readonly object[], Comments>();
