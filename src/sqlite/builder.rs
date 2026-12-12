// SPDX-FileCopyrightText: (C) 2023 Jason Ish <jason@codemonkey.net>
// SPDX-License-Identifier: MIT

use crate::queryparser;
use crate::sqlite::prelude::*;
use sqlx::SqlSafeStr;

/// Keep the JSON path literal in the SQL so SQLite can use expression indexes.
pub(super) fn json_path_literal(field: &str) -> String {
    sql_literal(&format!("$.{field}"))
}

fn sql_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

/// Fields whose values are arrays of strings, matched and aggregated on
/// their elements: the rule metadata in alerts, such as
/// `alert.metadata.attack_target`.
pub(crate) fn is_array_field(field: &str) -> bool {
    field.starts_with("alert.metadata.")
}

#[derive(Default)]
pub(crate) struct EventQueryBuilder {
    /// Is FTS available?
    fts: bool,

    select: Vec<String>,
    from: Vec<String>,
    left_join: Vec<String>,
    wheres: Vec<String>,
    group_by: Vec<String>,
    order_by: Option<(&'static str, &'static str)>,
    limit: i64,
    fts_phrases: Vec<String>,

    args: SqliteArguments,
}

impl EventQueryBuilder {
    pub(crate) fn new(fts: bool) -> Self {
        Self {
            fts,
            ..Default::default()
        }
    }

    pub(crate) fn select<T: Into<String>>(&mut self, field: T) -> &mut Self {
        self.select.push(field.into());
        self
    }

    pub(crate) fn selectjs(&mut self, field: &'static str) -> &mut Self {
        self.select.push(format!(
            "json_extract(events.source, '$.{field}') AS '{field}'"
        ));
        self
    }

    pub(crate) fn from<T: Into<String>>(&mut self, col: T) -> &mut Self {
        self.from.push(col.into());
        self
    }

    pub(crate) fn group_by<T: Into<String>>(&mut self, col: T) -> &mut Self {
        self.group_by.push(col.into());
        self
    }

    pub(crate) fn order_by(&mut self, field: &'static str, order: &str) -> &mut Self {
        let order = if order.eq_ignore_ascii_case("asc") {
            "ASC"
        } else {
            "DESC"
        };
        self.order_by = Some((field, order));
        self
    }

    /// Add a where statement without requiring a value.
    pub(crate) fn push_where<S>(&mut self, col: S) -> &mut Self
    where
        S: Into<String>,
    {
        self.wheres.push(col.into());
        self
    }

    pub(crate) fn wherejs<'a, A>(
        &mut self,
        field: &str,
        op: &'static str,
        arg: A,
    ) -> Result<&mut Self, sqlx::Error>
    where
        A: sqlx::Encode<'a, sqlx::Sqlite> + sqlx::Type<sqlx::Sqlite>,
    {
        let path = json_path_literal(field);
        self.wheres
            .push(format!("json_extract(events.source, {path}) {op} ?"));
        self.push_arg(arg)?;
        Ok(self)
    }

    pub(crate) fn push_fts<S>(&mut self, val: S) -> &mut Self
    where
        S: Into<String>,
    {
        self.fts_phrases.push(format!("\"{}\"", val.into()));
        self
    }

    pub(crate) fn push_arg<'a, T>(&mut self, value: T) -> Result<(), sqlx::Error>
    where
        T: sqlx::Encode<'a, sqlx::Sqlite> + sqlx::Type<sqlx::Sqlite>,
    {
        self.args.push(value)
    }

    pub(crate) fn limit(&mut self, limit: i64) -> &mut Self {
        self.limit = limit;
        self
    }

    /// Create a `where` expression using `json_extract`.
    ///
    /// This is the older way of extracting JSON from before the ->>
    /// operator, but it needs to be used if json_extract was used in
    /// the indexes.
    fn where_source_json_extract(
        &mut self,
        field: &str,
        op: &'static str,
        value: &str,
    ) -> Result<&mut Self, sqlx::Error> {
        if let Ok(i) = value.parse::<i64>() {
            self.wherejs(field, op, i)
        } else {
            self.wherejs(field, op, value)
        }
    }

    /// Create a `where` expression using `->>` where the value is
    /// extracted as a JSON value (real, integer, etc).
    fn where_source_json(
        &mut self,
        field: &str,
        op: &'static str,
        value: &str,
    ) -> Result<&mut Self, sqlx::Error> {
        self.push_where(format!("events.source->>{} {op} ?", sql_literal(field)));
        if let Ok(i) = value.parse::<i64>() {
            self.push_arg(i)?;
        } else {
            self.push_arg(value.to_string())?;
        }
        Ok(self)
    }

    pub(crate) fn add_left_join(&mut self, sql: String) {
        if !self.left_join.contains(&sql) {
            self.left_join.push(sql);
        }
    }

    pub(crate) fn left_join_from_query_string(
        &mut self,
        q: &[queryparser::QueryElement],
    ) -> Result<(), sqlx::Error> {
        for e in q {
            match &e.value {
                queryparser::QueryValue::KeyValue(k, _v) => {
                    if k == "dns.rrname" || k.starts_with("dns.queries") {
                        self.add_left_join(
                            "LEFT JOIN json_each(events.source, '$.dns.queries') AS _dns_queries"
                                .to_string(),
                        );
                    } else if k.starts_with("dns.answers.") {
                        self.add_left_join(
                            "LEFT JOIN json_each(events.source, '$.dns.answers') AS _dns_answers"
                                .to_string(),
                        );
                    }
                }
                queryparser::QueryValue::String(_) => {}
                queryparser::QueryValue::From(_) => {}
                queryparser::QueryValue::To(_) => {}
                queryparser::QueryValue::After(_) => {}
                queryparser::QueryValue::Before(_) => {}
                queryparser::QueryValue::Archived => {}
                queryparser::QueryValue::Escalated => {}
            }
        }
        Ok(())
    }

    pub(crate) fn apply_query_string(
        &mut self,
        q: &[queryparser::QueryElement],
    ) -> Result<(), sqlx::Error> {
        for e in q {
            match &e.value {
                queryparser::QueryValue::String(s) => {
                    if e.negated {
                        self.push_where("events.source NOT LIKE ?")
                            .push_arg(format!("%{s}%"))?;
                    } else if self.fts {
                        self.push_fts(s);
                    } else {
                        self.push_where("events.source LIKE ?")
                            .push_arg(format!("%{s}%"))?;
                    }
                }
                queryparser::QueryValue::KeyValue(k, v) => {
                    // First resolve some short-hand fields.
                    let k = match k.as_ref() {
                        "@sid" => "alert.signature_id",
                        "@sig" => "alert.signature",
                        _ => k,
                    };

                    match k {
                        "@ip" | "@mac" => {
                            if e.negated {
                                self.push_where("events.source NOT LIKE ?")
                                    .push_arg(format!("%{v}%"))?;
                            } else if self.fts {
                                self.push_fts(v);
                            } else {
                                self.push_where("events.source LIKE ?")
                                    .push_arg(format!("%{v}%"))?;
                            }
                        }
                        // These fields use '->>' style JSON extraction.
                        "src_port" | "dest_port" => {
                            if e.negated {
                                self.where_source_json(k, "!=", v)?;
                            } else {
                                self.where_source_json(k, "=", v)?;
                                // If FTS is enabled, some key/val searches
                                // can really benefit from it.
                                if self.fts {
                                    match k {
                                        "community_id" | "timestamp" => {
                                            self.push_fts(v);
                                        }
                                        _ => {
                                            if k.starts_with("dhcp") {
                                                self.push_fts(v);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        // Rule metadata values are arrays, so match any
                        // element.
                        _ if is_array_field(k) => {
                            let path = json_path_literal(k);
                            let op = if e.negated { "NOT EXISTS" } else { "EXISTS" };
                            self.push_where(format!(
                                "{op} (SELECT 1 FROM json_each(events.source, {path}) WHERE json_each.value = ?)"
                            ));
                            self.push_arg(v)?;
                        }
                        _ => {
                            if e.negated {
                                self.where_source_json_extract(k, "!=", v)?;
                            } else {
                                if k == "dns.type" && (v == "query" || v == "request") {
                                    self.push_where("(events.source->>'dns'->>'type' = 'query' OR events.source->>'dns'->>'type' = 'request')");
                                } else if k == "dns.type" && (v == "response" || v == "answer") {
                                    self.push_where("(events.source->>'dns'->>'type' = 'answer' OR events.source->>'dns'->>'type' = 'response')");
                                } else if k == "dns.rrname" || k == "dns.queries.rrname" {
                                    self.push_where("(events.source->>'dns'->>'rrname' = ? OR _dns_queries.value->>'rrname' = ?)");
                                    self.push_arg(v)?;
                                    self.push_arg(v)?;
                                } else if k.starts_with("dns.queries.") {
                                    let path: String = k
                                        .split('.')
                                        .skip(2)
                                        .map(sql_literal)
                                        .collect::<Vec<String>>()
                                        .join("->>");
                                    self.push_where(format!("_dns_queries.value->>{path} = ?"));
                                    self.push_arg(v)?;
                                } else if k.starts_with("dns.answers.") {
                                    let path: String = k
                                        .split('.')
                                        .skip(2)
                                        .map(sql_literal)
                                        .collect::<Vec<String>>()
                                        .join("->>");
                                    self.push_where(format!("_dns_answers.value->>{path} = ?"));
                                    self.push_arg(v)?;
                                } else if k.starts_with("dns.authorities") {
                                    // Lazy helper - can't be done with Elastic though.
                                    self.push_where("events.source->>'dns'->>'authorities' GLOB ?");
                                    self.push_arg(format!("*{v}*"))?;
                                } else if k.starts_with("dns.additionals") {
                                    // Lazy helper - can't be done with Elastic though.
                                    self.push_where("events.source->>'dns'->>'additionals' GLOB ?");
                                    self.push_arg(format!("*{v}*"))?;
                                } else {
                                    self.where_source_json_extract(k, "=", v)?;
                                }
                                // If FTS is enabled, some key/val searches
                                // can really benefit from it.
                                if self.fts {
                                    match k {
                                        "community_id" | "timestamp" => {
                                            self.push_fts(v);
                                        }
                                        _ => {
                                            if k.starts_with("dhcp") {
                                                self.push_fts(v);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                queryparser::QueryValue::From(ts) => {
                    self.timestamp_gte(ts)?;
                }
                queryparser::QueryValue::To(ts) => {
                    self.timestamp_lte(ts)?;
                }
                queryparser::QueryValue::After(ts) => {
                    self.timestamp_gt(ts)?;
                }
                queryparser::QueryValue::Before(ts) => {
                    self.timestamp_lt(ts)?;
                }
                queryparser::QueryValue::Archived => {
                    let value = if e.negated { 0 } else { 1 };
                    self.push_where("events.archived = ?").push_arg(value)?;
                }
                queryparser::QueryValue::Escalated => {
                    let value = if e.negated { 0 } else { 1 };
                    self.push_where("events.escalated = ?").push_arg(value)?;
                }
            }
        }
        Ok(())
    }

    pub(crate) fn timestamp_gte(
        &mut self,
        ts: &crate::datetime::DateTime,
    ) -> Result<&mut Self, sqlx::Error> {
        self.push_where("timestamp >= ?").push_arg(ts.to_nanos())?;
        Ok(self)
    }

    pub(crate) fn timestamp_gt(
        &mut self,
        ts: &crate::datetime::DateTime,
    ) -> Result<&mut Self, sqlx::Error> {
        self.push_where("timestamp > ?").push_arg(ts.to_nanos())?;
        Ok(self)
    }

    pub(crate) fn timestamp_lte(
        &mut self,
        ts: &crate::datetime::DateTime,
    ) -> Result<&mut Self, sqlx::Error> {
        self.push_where("timestamp <= ?").push_arg(ts.to_nanos())?;
        Ok(self)
    }

    pub(crate) fn timestamp_lt(
        &mut self,
        ts: &crate::datetime::DateTime,
    ) -> Result<&mut Self, sqlx::Error> {
        self.push_where("timestamp < ?").push_arg(ts.to_nanos())?;
        Ok(self)
    }

    #[cfg(test)]
    pub(crate) fn wheres(&self) -> &[String] {
        &self.wheres
    }

    pub(crate) fn build(mut self) -> Result<(sqlx::SqlStr, SqliteArguments), sqlx::Error> {
        let mut sql = String::new();

        sql.push_str("select ");
        sql.push_str(&self.select.join(", "));

        sql.push_str(" from ");
        sql.push_str(&self.from.join(", "));

        for left_join in &self.left_join {
            sql.push_str(&format!(" {left_join}"));
        }

        if !self.fts_phrases.is_empty() {
            let query = self.fts_phrases.join(" AND ");
            self.push_where("events.rowid in (select rowid from fts where fts match ?)");
            self.push_arg(query)?;
        }

        if !self.wheres.is_empty() {
            sql.push_str(" where ");
            sql.push_str(&self.wheres.join(" and "));
        }

        if !self.group_by.is_empty() {
            sql.push_str(" group by ");
            sql.push_str(&self.group_by.join(", "));
        }

        if let Some(order_by) = &self.order_by {
            sql.push_str(&format!(" order by {} {}", order_by.0, order_by.1));
        }

        if self.limit > 0 {
            sql.push_str(&format!(" limit {}", self.limit));
        }

        Ok((AssertSqlSafe(sql).into_sql_str(), self.args))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Parse a query string and return the WHERE clauses the builder
    /// produces for it.
    fn wheres_for(q: &str) -> Vec<String> {
        let elements = queryparser::parse(q, None).unwrap();
        let mut builder = EventQueryBuilder::new(false);
        builder.from("events");
        builder.apply_query_string(&elements).unwrap();
        builder.wheres().to_vec()
    }

    #[test]
    fn is_state_maps_to_columns() {
        assert!(wheres_for("is:archived").contains(&"events.archived = ?".to_string()));
        assert!(wheres_for("-is:archived").contains(&"events.archived = ?".to_string()));
        assert!(wheres_for("is:escalated").contains(&"events.escalated = ?".to_string()));
        assert!(wheres_for("-is:escalated").contains(&"events.escalated = ?".to_string()));
    }

    #[tokio::test]
    async fn matches_json_key_with_apostrophe() {
        let mut conn = SqliteConnection::connect(":memory:").await.unwrap();
        let mut builder = EventQueryBuilder::new(false);
        builder
            .select("count(*)")
            .from(r#"(select '{"owner''s_name":"O''Brien"}' as source) as events"#);
        builder
            .apply_query_string(&queryparser::parse("owner's_name:O'Brien", None).unwrap())
            .unwrap();
        let (sql, args) = builder.build().unwrap();
        let count: i64 = sqlx::query_scalar_with(sql, args)
            .fetch_one(&mut conn)
            .await
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn rule_metadata_matches_array_elements() {
        assert_eq!(
            wheres_for("alert.metadata.attack_target:Client_Endpoint"),
            vec![
                "EXISTS (SELECT 1 FROM json_each(events.source, '$.alert.metadata.attack_target') WHERE json_each.value = ?)"
            ]
        );
        assert_eq!(
            wheres_for("-alert.metadata.attack_target:Client_Endpoint"),
            vec![
                "NOT EXISTS (SELECT 1 FROM json_each(events.source, '$.alert.metadata.attack_target') WHERE json_each.value = ?)"
            ]
        );
    }
}
