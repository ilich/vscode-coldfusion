<cfsetting enablecfoutputonly="true" requesttimeout="120">
<cfprocessingdirective pageencoding="utf-8">
<cfset stats = structNew()>
<cfset stats.count = 0>
<cfset stats["started"] = now()>

<cflock name="import_job" type="exclusive" timeout="30" throwontimeout="false">
    <cfdirectory action="list" directory="#expandPath('./incoming')#" filter="*.csv" name="qFiles">
    <cfloop query="qFiles">
        <cffile action="read" file="#qFiles.directory#/#qFiles.name#" variable="content">
        <cfloop list="#content#" delimiters="#chr(10)#" index="line">
            <cfif NOT len(trim(line)) OR left(line, 1) IS "##">
                <cfcontinue>
            </cfif>
            <cfset fields = listToArray(line, ",", true)>
            <cfif arrayLen(fields) LT 3>
                <cflog file="import" text="bad line in #qFiles.name#: #line#">
            <cfelse>
                <cftransaction>
                    <cfquery datasource="shop">
                        INSERT INTO products (sku, name, price)
                        VALUES (
                            <cfqueryparam value="#fields[1]#" cfsqltype="cf_sql_varchar">,
                            <cfqueryparam value="#fields[2]#" cfsqltype="cf_sql_varchar">,
                            <cfqueryparam value="#val(fields[3])#" cfsqltype="cf_sql_decimal">
                        )
                    </cfquery>
                </cftransaction>
                <cfset stats.count = stats.count + 1>
            </cfif>
        </cfloop>
    </cfloop>
</cflock>

<cfloop from="1" to="10" index="i" step="2">
    <cfif i GTE 7><cfbreak></cfif>
    <cfoutput>#i# </cfoutput>
</cfloop>

<cfset n = 0>
<cfloop condition="n LT 5">
    <cfset n++>
</cfloop>

<cfthread name="cleanup" action="run" priority="low">
    <cfset sleep(100)>
    <cffile action="delete" file="#expandPath('./incoming/done.flag')#">
</cfthread>

<cfif stats.count GT 0 AND NOT structIsEmpty(stats)>
    <cfoutput>Imported #stats.count# products in #dateDiff("s", stats.started, now())# s.#chr(10)#</cfoutput>
<cfelse>
    <cfdump var="#stats#" label="Nothing imported">
</cfif>
<cfsetting enablecfoutputonly="false">
