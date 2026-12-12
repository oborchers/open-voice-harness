import { InputError } from '@ovh/core/contracts';

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new InputError('Invalid JSON body');
    throw error;
  }
}
