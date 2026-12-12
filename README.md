# Cafe POS System

Multi-tenant, multi-branch, offline-capable Point of Sale mobile app for coffee shops and F&B establishments, built with **Expo (React Native + TypeScript)** and **Supabase (PostgreSQL, Auth, RLS)**.

## Key Features
- **Multi-Tenant & Multi-Branch:** Strict tenant isolation enforced at the PostgreSQL Row Level Security (RLS) layer.
- **Role-Based Access Control (RBAC):** Configurable roles (`owner`, `admin`, `manager`, `cashier`, `staff`) and granular permissions (`orders.create`, `discounts.apply`, `inventory.manage`, `reports.view`, `employees.manage`, `business.manage`, etc.).
- **Cashier POS:** Tablet split-view & phone layouts, product customization (options/add-ons/notes), integer-centavo pricing (`PricingService`), idempotent `create_order` RPC, cash change calculation, and manually-verified e-wallet/card tender tracking.
- **Inventory & Recipes:** Ingredients, branch stock levels, automatic recipe-based stock deductions on sale, stock restock/waste/adjustments (`adjust_stock`), and stock restoration on refund (`cancel_or_refund_order`).
- **Dashboard & Reports:** Real DB-backed sales totals, payment breakdown, top products, and low-stock alerts (`get_dashboard_summary`).
- **Offline Support:** `expo-sqlite` local catalog cache and offline cash-order outbox with idempotent sync.

## Quick Start
1. Copy `.env.example` to `.env` and set `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` (publishable key only — never `service_role`).
2. Install and run:
   ```zsh
   npm install
   npx expo start -c
   ```
3. Run checks:
   ```zsh
   npm run typecheck
   npm test
   ```

## Documentation
- [Architecture](docs/ARCHITECTURE.md)
- [Database Design](docs/DATABASE_DESIGN.md)
- [Security Audit](docs/SECURITY_AUDIT.md)
- [API & RPC Documentation](docs/API_DOCUMENTATION.md)
- [Environment Setup](docs/ENVIRONMENT_SETUP.md)
- [Testing Strategy](docs/TESTING_STRATEGY.md)
- [Deployment, Backups & Recovery](docs/DEPLOYMENT.md)
- [Free-Tier Resource Monitoring](docs/RESOURCE_MONITORING.md)
- [Known Issues](docs/KNOWN_ISSUES.md)
- [Changelog](docs/CHANGELOG.md)
