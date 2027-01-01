<!--- Helpers shared by several pages. --->
<cfset formatMoney = function(required numeric amount, string currency = "EUR") {
    return numberFormat(amount, "9,999.00") & " " & currency;
}>
<cfset byName = (a, b) => compare(a.name, b.name)>

<cffunction name="slugify" returntype="string" output="false">
    <cfargument name="text" type="string" required="true">
    <cfset var slug = lCase(trim(arguments.text))>
    <cfset slug = reReplace(slug, "[^a-z0-9]+", "-", "all")>
    <cfreturn reReplace(slug, "^-|-$", "", "all")>
</cffunction>

<cfscript>
    cache = new component {
        variables.store = {};
        function get(key) { return variables.store[key] ?: ""; }
        function put(key, value) { variables.store[key] = value; return this; }
    };

    function initials(required string name) {
        return name.listToArray(" ").map((part) => left(part, 1)).toList("");
    }

    people = [{ name: "Ada Lovelace" }, { name: "Alan Turing" }];
    people.sort(byName);
    for (p in people) {
        cache.put(p.name, initials(p.name));
    }
    total = people.reduce(function(sum, p) { return sum + len(p.name); }, 0);
</cfscript>

<cfoutput>
    <ul>
    <cfloop array="#people#" item="person">
        <li id="#slugify(person.name)#">#person.name# (#cache.get(person.name)#) &ndash; #formatMoney(len(person.name) * 1.5)#</li>
    </cfloop>
    </ul>
    <p>#total GT 20 ? "long names" : "short names"#</p>
</cfoutput>
