import { ArgumentsHost, Catch, ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from '@prisma/client';

/** Turns expected database conflicts into messages a person can act on. */
@Catch()
export class DatabaseErrorFilter extends BaseExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    if (!(error instanceof HttpException) && error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') return super.catch(new ConflictException('A record with the same details already exists.'), host);
      if (error.code === 'P2025' || error.code === 'P2003') return super.catch(new NotFoundException('A record used by this action was not found.'), host);
      if (error.code === 'P2034' || error.code === 'P2028') return super.catch(new ConflictException('The system was busy. Please try again.'), host);
    }
    super.catch(error, host);
  }
}
