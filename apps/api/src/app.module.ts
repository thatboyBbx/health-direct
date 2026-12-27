import { Controller, Get, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth/auth.controller';
import { CatalogueController } from './catalogue/catalogue.controller';
import { AuthGuard, Public } from './common/access';
import { DatabaseErrorFilter } from './common/errors';
import { PeopleController } from './people/people.controller';
import { PrescriptionsController } from './pos/prescriptions.controller';
import { MedicalAidsController } from './pos/medical-aids.controller';
import { DispensaryController } from './pos/dispensary.controller';
import { CustomersController } from './pos/customers.controller';
import { OrdersController } from './pos/orders.controller';
import { TillCatalogueController } from './pos/till-catalogue.controller';
import { SalesController } from './pos/sales.controller';
import { TillsController } from './pos/tills.controller';
import { ReportsController } from './reports/reports.controller';
import { SitesController } from './sites/sites.controller';
import { RequestsController } from './stock/requests.controller';
import { StockController } from './stock/stock.controller';

@Controller()
class HealthController {
  @Public() @Get('health') health() { return { status: 'ok', service: 'health-direct-api' }; }
}

@Module({
  controllers: [HealthController, AuthController, PeopleController, SitesController, CatalogueController, StockController, RequestsController, PrescriptionsController, TillsController, TillCatalogueController, CustomersController, DispensaryController, MedicalAidsController, OrdersController, SalesController, ReportsController],
  providers: [{ provide: APP_GUARD, useClass: AuthGuard }, { provide: APP_FILTER, useClass: DatabaseErrorFilter }],
})
export class AppModule {}
