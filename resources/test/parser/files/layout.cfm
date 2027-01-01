<cfsilent>
    <cfparam name="attributes.title" default="Shop">
    <cfset navItems = [
        { href: "/", label: "Home" },
        { href: "/orders.cfm", label: "Orders" },
        { href: "/account.cfm", label: "Account", hidden: !session.keyExists("user") }
    ]>
</cfsilent>
<cfsavecontent variable="navHtml">
    <nav>
    <cfoutput>
        <cfloop array="#navItems#" item="item" index="i">
            <cfif NOT (item.hidden ?: false)>
                <a href="#item.href#"<cfif cgi.script_name EQ item.href> class="active"</cfif>>#item.label#</a>
            </cfif>
        </cfloop>
    </cfoutput>
    </nav>
</cfsavecontent>
<cfoutput>
<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <title>#encodeForHTML(attributes.title)# | Shop</title>
    <script>
        window.app = { debug: false, user: "#session.keyExists('user') ? session.user.name : ''#" };
        if (window.app.debug && 1 < 2) { console.log("debug"); }
    </script>
</head>
<body>
    #navHtml#
    <main>
        <cfscript>
            greeting = hour(now()) < 12 ? "Good morning" : "Hello";
            if (session.keyExists("user")) {
                greeting &= ", " & session.user.name;
            }
            echo("<h2>" & greeting & "</h2>");
        </cfscript>
        <p>It is #timeFormat(now(), "HH:mm")#.</p>
        <cfinclude template="#attributes.body#">
    </main>
    <footer>&copy; #year(now())# Shop</footer>
</body>
</html>
</cfoutput>
