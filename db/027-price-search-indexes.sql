-- The leading round key also supports enumerating the live round options.
CREATE INDEX price_search_round_group_region
    ON orth_catalog.price_record
    ((coalesce(source#>>'{procurement_scope,round_id}', 'GH-HD2024-1')), published_group, region, price_id);

CREATE INDEX price_search_published_group
    ON orth_catalog.price_record (published_group)
    WHERE published_group IS NOT NULL;
