import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { resolve } from 'node:path';
import { AppModule } from './app.module';
async function bootstrap() {
  const staffTest = process.env.HEALTH_DIRECT_STAFF_TEST === '1';
  if (staffTest && new URL(process.env.DATABASE_URL || '').searchParams.get('schema') !== 'health_direct_staff_test') {
    throw new Error('Staff testing requires its dedicated database schema.');
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: true });
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.use((_req: unknown, res: { setHeader: (name:string,value:string)=>void }, next: ()=>void) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', staffTest
      ? "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
      : "default-src 'none'; frame-ancestors 'none'");
    if (staffTest) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });
  if (staffTest) {
    app.setGlobalPrefix('api');
    app.useStaticAssets(resolve(__dirname, '../../web/dist-staff'), { dotfiles: 'deny' });
  } else {
    app.enableCors({ origin: 'http://localhost:5173' });
  }
  await app.listen(process.env.PORT ?? 3107, staffTest ? process.env.STAFF_LISTEN_HOST || '127.0.0.1' : '127.0.0.1');
}
void bootstrap();
