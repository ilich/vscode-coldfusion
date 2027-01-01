<cfparam name="url.page" type="integer" default="1">
<cfparam name="url.status" default="">
<cfset pageSize = 25>
<cfset offset = (url.page - 1) * pageSize>

<cfquery name="qOrders" datasource="shop">
    SELECT o.id, o.total, o.status, c.name AS customer
    FROM orders o
    JOIN customers c ON c.id = o.customer_id
    <cfif len(url.status)>
        WHERE o.status = <cfqueryparam value="#url.status#" cfsqltype="cf_sql_varchar">
    </cfif>
    ORDER BY o.created_at DESC
    LIMIT #pageSize# OFFSET #offset#
</cfquery>

<!DOCTYPE html>
<html lang="en">
<head>
    <title>Orders</title>
    <style>
        td.total { text-align: right; }
    </style>
</head>
<body>
<cfoutput>
    <h1>Orders (#qOrders.recordCount#)</h1>
    <p>Prices in ## are in EUR.</p>
    <cfif qOrders.recordCount EQ 0>
        <p class="empty">No orders yet.</p>
    <cfelseif qOrders.recordCount GT 100>
        <p class="warn">Showing the first #pageSize# of many.</p>
    <cfelse>
        <p>Page #url.page#</p>
    </cfif>
    <table>
        <cfloop query="qOrders">
            <tr class="#qOrders.currentRow MOD 2 ? 'odd' : 'even'#">
                <td><a href="order.cfm?id=#qOrders.id#">#encodeForHTML(qOrders.customer)#</a></td>
                <td class="total">#numberFormat(qOrders.total, "9,999.99")#</td>
                <td>#uCase(left(qOrders.status, 1)) & lCase(mid(qOrders.status, 2, 100))#</td>
            </tr>
        </cfloop>
    </table>
    <cfif url.page GT 1>
        <a href="?page=#url.page - 1#">Previous</a>
    </cfif>
</cfoutput>
<!--- Old pager, kept for reference:
<cfinclude template="pager.cfm">
--->
</body>
</html>
