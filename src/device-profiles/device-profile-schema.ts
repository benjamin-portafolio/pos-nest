import { SCHEMA_FINGERPRINT_SQL } from '../recovery/recovery-schema';

/** Estructuras técnicas centrales: nunca forman parte del snapshot comercial. */
export const DEVICE_PROFILE_TABLES = [
  'device_registry_state',
  'device_model_counters',
  'device_profiles',
  'device_profile_requests',
  'device_profile_adoptions',
] as const;
export const DEVICE_PROFILE_DDL = [
  `CREATE TABLE device_registry_state (
    singleton boolean PRIMARY KEY DEFAULT true CONSTRAINT ck_device_registry_singleton CHECK(singleton),
    registry_id uuid NOT NULL UNIQUE,
    directory_revision bigint NOT NULL DEFAULT 0 CONSTRAINT ck_device_directory_revision CHECK(directory_revision>=0),
    status text COLLATE "C" NOT NULL CONSTRAINT ck_device_registry_status CHECK(status IN ('ready','unavailable')),
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE device_model_counters (
    registry_id uuid NOT NULL REFERENCES device_registry_state(registry_id) ON DELETE RESTRICT,
    model_key_version smallint NOT NULL CONSTRAINT ck_device_counter_version CHECK(model_key_version=1),
    model_key text COLLATE "C" NOT NULL CONSTRAINT ck_device_counter_key CHECK(char_length(model_key) BETWEEN 1 AND 2048),
    last_assigned bigint NOT NULL CONSTRAINT ck_device_counter_positive CHECK(last_assigned>0),
    PRIMARY KEY(registry_id,model_key_version,model_key)
  )`,
  `CREATE TABLE device_profiles (
    registry_id uuid NOT NULL, device_id text COLLATE "C" NOT NULL CONSTRAINT ck_device_id CHECK(char_length(device_id) BETWEEN 1 AND 120),
    platform text COLLATE "C" NOT NULL CONSTRAINT ck_device_platform CHECK(platform IN ('android','ios','macos','windows','unknown')),
    model_key_version smallint NOT NULL CONSTRAINT ck_device_profile_version CHECK(model_key_version=1),
    model_key text COLLATE "C" NOT NULL CONSTRAINT ck_device_profile_key CHECK(char_length(model_key) BETWEEN 1 AND 2048),
    manufacturer text CONSTRAINT ck_device_manufacturer CHECK(char_length(manufacturer) BETWEEN 1 AND 80),
    model_code text CONSTRAINT ck_device_model_code CHECK(char_length(model_code) BETWEEN 1 AND 120),
    reported_model_label text CONSTRAINT ck_device_reported_label CHECK(char_length(reported_model_label) BETWEEN 1 AND 120),
    model_label text NOT NULL CONSTRAINT ck_device_label CHECK(char_length(model_label) BETWEEN 1 AND 201),
    model_sequence bigint NOT NULL CONSTRAINT ck_device_sequence CHECK(model_sequence>0),
    custom_name text CONSTRAINT ck_device_custom_name CHECK(char_length(custom_name) BETWEEN 1 AND 80),
    profile_revision bigint NOT NULL DEFAULT 1 CONSTRAINT ck_device_profile_revision CHECK(profile_revision>0),
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(registry_id,device_id),
    UNIQUE(registry_id,model_key_version,model_key,model_sequence),
    FOREIGN KEY(registry_id,model_key_version,model_key) REFERENCES device_model_counters(registry_id,model_key_version,model_key) ON DELETE RESTRICT
  )`,
  `CREATE TABLE device_profile_requests (
    registry_id uuid NOT NULL REFERENCES device_registry_state(registry_id) ON DELETE RESTRICT,
    device_id text COLLATE "C" NOT NULL CONSTRAINT ck_device_request_id CHECK(char_length(device_id) BETWEEN 1 AND 120),
    request_id uuid NOT NULL, operation text NOT NULL CONSTRAINT ck_device_operation CHECK(operation IN ('register','edit')),
    request_canonical text NOT NULL,
    http_status smallint NOT NULL CONSTRAINT ck_device_receipt_status CHECK(http_status IN (200,404,409)),
    response_json jsonb NOT NULL CONSTRAINT ck_device_receipt_object CHECK(jsonb_typeof(response_json)='object'),
    created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(registry_id,device_id,request_id)
  )`,
  `CREATE TABLE device_profile_adoptions (
    request_id uuid PRIMARY KEY, registry_id uuid NOT NULL REFERENCES device_registry_state(registry_id) ON DELETE RESTRICT,
    server_instance_id uuid NOT NULL, generation_id uuid NOT NULL,
    device_id text COLLATE "C" NOT NULL CONSTRAINT ck_device_adoption_id CHECK(char_length(device_id) BETWEEN 1 AND 120),
    token_hash char(64) COLLATE "C" NOT NULL UNIQUE CONSTRAINT ck_device_adoption_hash CHECK(token_hash ~ '^[0-9a-f]{64}$'),
    state text NOT NULL CONSTRAINT ck_device_adoption_state CHECK(state IN ('pending','approved','revoked','expired')),
    expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    approved_at timestamptz, approved_by text, reason text,
    CONSTRAINT ck_device_adoption_approval CHECK(state<>'approved' OR (approved_at IS NOT NULL AND char_length(approved_by) BETWEEN 1 AND 120 AND char_length(reason) BETWEEN 1 AND 1024))
  )`,
  `CREATE INDEX ix_device_adoption_state ON device_profile_adoptions(registry_id,device_id,state)`,
  `CREATE UNIQUE INDEX ux_device_adoption_owner ON device_profile_adoptions(registry_id,device_id) WHERE state='approved'`,
];

/** Incluye collation: el orden C forma parte del wire y de las claves v1. */
export const DEVICE_PROFILE_FINGERPRINT_SQL = SCHEMA_FINGERPRINT_SQL.replace(
  "a.attnotnull||':'||coalesce",
  "a.attnotnull||':'||a.attcollation::regcollation::text||':'||coalesce",
);
