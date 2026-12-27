import { Prisma } from '@prisma/client';

/**
 * Where ZIMRA fiscalisation plugs in. Until a device or the FDMS API is chosen, every sale is saved as
 * NOT_CONFIGURED and its receipt says that it is not a fiscal tax invoice.
 *
 * To connect one: save new sales as PENDING, send them from here after the sale is stored, and update
 * fiscalStatus and fiscalData with the answer. Never call a device inside the sale's own transaction.
 */
export const initialFiscalState: { fiscalStatus: string; fiscalData?: Prisma.InputJsonValue } = { fiscalStatus: 'NOT_CONFIGURED' };
