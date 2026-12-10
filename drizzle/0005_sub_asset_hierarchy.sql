ALTER TABLE `assets` DROP INDEX `assets_assetId_unique`;--> statement-breakpoint
ALTER TABLE `assets` DROP INDEX `assets_asset_id_idx`;--> statement-breakpoint
ALTER TABLE `assets` ADD `subAssetKey` varchar(80) GENERATED ALWAYS AS (coalesce(`subAssetId`, '')) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE `assets` ADD CONSTRAINT `assets_asset_sub_asset_idx` UNIQUE(`assetId`,`subAssetKey`);--> statement-breakpoint
CREATE INDEX `assets_asset_id_idx` ON `assets` (`assetId`);