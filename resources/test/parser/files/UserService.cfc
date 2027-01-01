<!--- A tag-based service component: users in a database table. --->
<cfcomponent displayname="UserService" output="false" hint="Reads and writes users">

    <cfproperty name="datasource" type="string" default="app">
    <cfproperty name="cache" type="struct">

    <cffunction name="init" access="public" returntype="UserService" output="false">
        <cfargument name="datasource" type="string" required="true">
        <cfset variables.datasource = arguments.datasource>
        <cfset variables.cache = {}>
        <cfreturn this>
    </cffunction>

    <cffunction name="getById" access="public" returntype="query" output="false">
        <cfargument name="id" type="numeric" required="true">
        <cfset var qUser = "">
        <cfif structKeyExists(variables.cache, arguments.id)>
            <cfreturn variables.cache[arguments.id]>
        </cfif>
        <cfquery name="qUser" datasource="#variables.datasource#">
            SELECT id, name, email, created_at
            FROM users
            WHERE id = <cfqueryparam value="#arguments.id#" cfsqltype="cf_sql_integer">
              AND deleted = 0
        </cfquery>
        <cfset variables.cache[arguments.id] = qUser>
        <cfreturn qUser>
    </cffunction>

    <cffunction name="save" access="public" returntype="boolean" output="false">
        <cfargument name="user" type="struct" required="true">
        <cftry>
            <cftransaction>
                <cfquery datasource="#variables.datasource#">
                    UPDATE users
                    SET name = <cfqueryparam value="#arguments.user.name#" cfsqltype="cf_sql_varchar">,
                        email = <cfqueryparam value="#lCase(arguments.user.email)#" cfsqltype="cf_sql_varchar">
                    WHERE id = <cfqueryparam value="#arguments.user.id#" cfsqltype="cf_sql_integer">
                </cfquery>
            </cftransaction>
            <cfset structDelete(variables.cache, arguments.user.id)>
            <cfcatch type="database">
                <cflog file="users" text="save failed: #cfcatch.message#">
                <cfreturn false>
            </cfcatch>
        </cftry>
        <cfreturn true>
    </cffunction>

    <cffunction name="count" access="public" returntype="numeric" output="false">
        <cfset var total = 0>
        <cfloop collection="#variables.cache#" item="local.key">
            <cfset total += variables.cache[local.key].recordCount>
        </cfloop>
        <cfreturn total GT 0 ? total : -1>
    </cffunction>

</cfcomponent>
