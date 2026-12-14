-- Client names may repeat (client request): only the company code is unique.
DROP INDEX IF EXISTS "CustomerCompany_clientId_name_key";
