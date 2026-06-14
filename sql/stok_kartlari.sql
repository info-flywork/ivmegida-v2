-- Ivme — Mikro stok kartı önbelleği (MariaDB / phpMyAdmin)
-- Veritabanı: mayancur_ivme_invoices

CREATE TABLE IF NOT EXISTS stok_kartlari (
  firma_kodu VARCHAR(32) NOT NULL,
  calisma_yili SMALLINT NOT NULL,
  sto_kod VARCHAR(64) NOT NULL,
  sto_guid VARCHAR(36) DEFAULT NULL,
  sto_isim VARCHAR(512) DEFAULT NULL,
  sto_kisa_ismi VARCHAR(256) DEFAULT NULL,
  sto_birim1_ad VARCHAR(32) DEFAULT NULL,
  bar_kodu VARCHAR(64) DEFAULT NULL,
  sto_perakende_vergi SMALLINT DEFAULT NULL,
  sto_toptan_vergi SMALLINT DEFAULT NULL,
  sto_standartmaliyet DECIMAL(18, 6) DEFAULT NULL,
  sto_pasif_fl TINYINT(1) DEFAULT NULL,
  sto_anagrup_kod VARCHAR(8) DEFAULT NULL,
  ozet_json JSON DEFAULT NULL,
  olusturma_zaman DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  guncelleme_zaman DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (firma_kodu, calisma_yili, sto_kod),
  KEY idx_stok_bar (firma_kodu, calisma_yili, bar_kodu),
  KEY idx_stok_guid (sto_guid),
  KEY idx_stok_guncelleme (firma_kodu, calisma_yili, guncelleme_zaman)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stok_kart_meta (
  firma_kodu VARCHAR(32) NOT NULL,
  calisma_yili SMALLINT NOT NULL,
  kayit_sayisi INT NOT NULL DEFAULT 0,
  son_tam_senkron DATETIME DEFAULT NULL,
  son_artim_senkron DATETIME DEFAULT NULL,
  PRIMARY KEY (firma_kodu, calisma_yili)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
